"""In-process checkout traffic. Synthetic time, resources and failures only."""
import random
import uuid
from dataclasses import dataclass

DEPENDENCIES = {
    "Gateway": ["Auth", "Order"], "Auth": [], "Order": ["Inventory", "Payment", "Shipping"],
    "Inventory": [], "Payment": [], "Shipping": [],
}
OPERATIONS = dict(zip(DEPENDENCIES, [
    "POST /checkout", "Validate session", "Create order", "Reserve stock",
    "Authorize charge", "Quote shipment",
]))
BASE = dict(zip(DEPENDENCIES, [9, 15, 11, 23, 42, 30]))


@dataclass(frozen=True)
class Fault:
    service: str
    signature: str
    latency: int
    cpu: int
    memory: int
    cause: str
    remedy: str
    level: str = "error"


FAULTS = {
    "pool": Fault("Order", "Connection pool exhausted", 1300, 63, 59,
                  "Order exhausted its database connection pool",
                  "Recycle idle database connections"),
    "timeout": Fault("Payment", "Provider request timed out", 3000, 52, 57,
                     "The payment provider exceeded the request deadline",
                     "Switch to the standby payment adapter"),
    "memory": Fault("Auth", "Heap near limit", 520, 88, 98,
                    "Auth heap pressure stalled session validation",
                    "Restart one Auth replica and clear its session cache", "warn"),
    "latency": Fault("Shipping", "Quote queue saturated", 1200, 96, 53,
                     "Shipping queue saturation delayed quotes",
                     "Add a Shipping worker", "warn"),
    "inventory": Fault("Inventory", "Stock lock conflict", 390, 76, 58,
                       "Concurrent reservations contended for the stock lock",
                       "Release stale reservation locks"),
    "deploy": Fault("Gateway", "Release v2 route mismatch", 18, 41, 44,
                    "Gateway release v2 broke checkout routing",
                    "Revert Gateway to release v1"),
    "dependency": Fault("Shipping", "Carrier upstream unavailable", 1010, 38, 52,
                        "The external carrier dependency is unavailable",
                        "Enable cached carrier quotes"),
}


def checkout(fault="healthy", rng=random):
    """Return correlated spans, including duration and downstream failure propagation."""
    trace = uuid.uuid4().hex
    problem = FAULTS.get(fault)
    spans = []

    def call(service, parent=None):
        span = uuid.uuid4().hex[:16]
        cpu, memory = rng.randint(18, 44), rng.randint(32, 58)
        latency = BASE[service] + rng.randint(0, 10)
        level, message = "info", "completed"
        if problem and service == problem.service:
            latency += problem.latency
            cpu, memory = problem.cpu, problem.memory
            level, message = problem.level, problem.signature
        else:
            for dep in DEPENDENCIES[service]:
                elapsed, status = call(dep, span)
                latency += elapsed
                if status == "error":
                    level, message = "error", f"Downstream {dep} failed"
                    break
                if status == "warn":
                    level, message = "warn", f"Downstream {dep} slow"
        spans.append(dict(service=service, message=f"{OPERATIONS[service]} | {message}",
                          level=level, latency=latency, cpu=cpu, memory=memory,
                          trace_id=trace, span_id=span, parent_id=parent))
        return latency, level

    call("Gateway")
    return spans
