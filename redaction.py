"""Best-effort masking for untrusted telemetry. Never submit production secrets."""
import re

MASK = "[REDACTED]"
SENSITIVE = re.compile(
    r"password|passwd|pwd|secret|token|api[-_ ]?key|authorization|cookie|"
    r"credential|private[-_ ]?key|card[-_ ]?(?:number|no)|cvv|ssn|email|phone",
    re.I,
)
_RULES = [
    (r"-----BEGIN [^\n]*?PRIVATE KEY-----.*?(?:-----END [^\n]*?PRIVATE KEY-----|\Z)", MASK),
    (r"\b(?:set-cookie|cookie|authorization)\s*:\s*[^\r\n]+", MASK),
    (r"\b(?:bearer|basic)\s+[^\s,;\x22']+", MASK),
    (r"(://)[^/\s@]+:[^/\s@]+@", r"\1" + MASK + "@"),
    (r"(\b[\w-]*(?:" + SENSITIVE.pattern + r")[\w-]*[\x22']?\s*[:=]\s*)"
     r"(?:\x22(?:\\.|[^\x22\\])*\x22|'(?:\\.|[^'\\])*'|[^\s&,;}]+)", r"\1" + MASK),
    (r"\b[\w.+-]+@[\w.-]+\.[\w-]+\b", MASK),
    (r"\b(?:\d[ -]?){12,18}\d\b|\b\d{3}-\d{2}-\d{4}\b", MASK),
    (r"\b(?:\d{1,3}\.){3}\d{1,3}\b", MASK),
    (r"\b(?:sk-|sam_|sai_|gh[pousr]_|AKIA|eyJ)[\w.\-]{12,}", MASK),
]
RULES = [(re.compile(pattern, re.I | re.S), replacement) for pattern, replacement in _RULES]


def redact(value):
    if isinstance(value, dict):
        return {redact(k): MASK if SENSITIVE.search(k) else redact(v) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value]
    if isinstance(value, str):
        for pattern, replacement in RULES:
            value = pattern.sub(replacement, value)
    return value
