"""Independent regression cases for the local incident attribution engine."""
import unittest

from engine import detect, rank


def span(trace_id, span_id, service, level, latency, message, parent_id=None):
    return dict(trace_id=trace_id, span_id=span_id, service=service, level=level,
                latency=latency, message=message, parent_id=parent_id)


class TraceAttribution(unittest.TestCase):
    def test_runbook_is_scoped_to_matching_service(self):
        wrong = rank("Inventory", ["Inventory · Connection pool exhausted"])[0]
        self.assertIsNone(wrong["runbook"])
        self.assertIn("Trigger unconfirmed", wrong["cause"])
        self.assertTrue(wrong["cause"].startswith("Inventory "))
        right = rank("Order", ["Order · Connection pool exhausted"])[0]
        self.assertEqual(right["runbook"], "pool")
        self.assertEqual(right["confidence"], 94)

    def test_repeated_service_keeps_independent_sibling(self):
        rows = [
            span("repeat", "g", "Gateway", "error", 3350, "Aggregation unsuccessful"),
            span("repeat", "a", "Order", "error", 3100, "Order A request failed", "g"),
            span("repeat", "b", "Order", "error", 900, "Order B storage failed", "g"),
            span("repeat", "p", "Payment", "error", 3000, "Charge call failed", "a"),
        ]
        for events in (rows, list(reversed(rows))):
            findings = {match["service"]: match for match in detect(events, {}, 10)}
            self.assertEqual(set(findings), {"Order", "Payment"})
            self.assertEqual(findings["Order"]["sample"]["span_id"], "b")

    def test_unknown_downstream_failure(self):
        rows = [
            span("checkout", "g", "Gateway", "error", 3321, "POST /checkout failed"),
            span("checkout", "o", "Order", "error", 3260, "Charge RPC deadline exceeded", "g"),
            span("checkout", "p", "Payment", "error", 3180, "Processor did not respond", "o"),
        ]
        match, = detect(rows, {}, 10)
        self.assertEqual(match["service"], "Payment")
        self.assertIsNone(rank("Payment", [match["sample"]["message"]])[0]["runbook"])

    def test_healthy_sibling_is_not_causal_evidence(self):
        rows = [
            span("healthy-sibling", "g", "Gateway", "error", 1829, "Invalid response"),
            span("healthy-sibling", "o", "Order", "info", 115, "Order prepared", "g"),
            span("healthy-sibling", "p", "Payment", "info", 85, "Charge authorized", "o"),
        ]
        self.assertEqual([m["service"] for m in detect(rows, {}, 10)], ["Gateway"])

    def test_trace_ids_scope_parent_suppression(self):
        rows = [
            span("one", "x", "Inventory", "error", 1000, "Unexpected storage failure"),
            span("two", "x", "Gateway", "error", 1700, "Checkout failed"),
            span("two", "y", "Payment", "error", 1600, "Charge rejected", "x"),
        ]
        self.assertEqual({m["service"] for m in detect(rows, {}, 10)}, {"Inventory", "Payment"})

    def test_healthy_trace(self):
        rows = [
            span("healthy", "g", "Gateway", "info", 187, "Checkout completed"),
            span("healthy", "o", "Order", "info", 146, "Order created", "g"),
            span("healthy", "p", "Payment", "info", 120, "Charge authorized", "o"),
        ]
        self.assertEqual(detect(rows, {}, 10), [])
