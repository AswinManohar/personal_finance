from __future__ import annotations

import base64
import codecs
from dataclasses import dataclass
from email.utils import parseaddr
import math
import re
from typing import Any, Literal, Optional

KONTOWECKER_SENDER = "noreply@kontowecker.de"

LineKind = Literal["clean", "flagged", "incoming", "settlement"]

_AMOUNT_PATTERN = re.compile(r"^(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2}$")

_HEX2_PATTERN = re.compile(r"^[0-9A-Fa-f]{2}$")
_SOFT_BREAK_PATTERN = re.compile(r"=\r?\n")
_ENCODED_WORD_PATTERN = re.compile(r"=\?([^?]+)\?([BbQq])\?([^?]*)\?=")

_BR_TAG = re.compile(r"<br\s*/?>", re.IGNORECASE)
_CLOSING_P_TAG = re.compile(r"</p>", re.IGNORECASE)
_ANY_TAG = re.compile(r"<[^>]+>")

_SUBJECT_PATTERN = re.compile(r"(\d+)\s+neue[rn]?\s+(?:Umsatz|Umsätze)", re.IGNORECASE)
# Greedy counterparty group so counterparties containing colons survive by
# backtracking to the last colon before the signed EUR amount.
_LINE_PATTERN = re.compile(r"^(.+):\s*([+-]?[\d.,]+)\s*EUR$")
_BALANCE_LABEL = re.compile(r"^neuer\s+saldo$", re.IGNORECASE)
_HEADER_MARKER = re.compile(r"verbucht:", re.IGNORECASE)
_ADVANZIA_MARKER = re.compile(r"advanzia", re.IGNORECASE)
_EURO_AMOUNT = re.compile(r"\d+,\d{2}\s*EUR|EUR\s*\d+,\d{2}")


@dataclass(frozen=True)
class SparkasseLine:
    kind: LineKind
    counterparty: str
    amount: Optional[float]
    raw: str
    reason: Optional[str] = None


def parse_german_amount(text: str) -> Optional[float]:
    """Parse strictly German-formatted EUR amounts, refusing ambiguous formats."""
    trimmed = text.strip()
    if not _AMOUNT_PATTERN.fullmatch(trimmed):
        return None
    try:
        value = float(trimmed.replace(".", "").replace(",", "."))
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def find_part(payload: dict[str, Any], mime_type: str) -> Optional[dict[str, Any]]:
    """Depth-first search of a Gmail MIME tree for a matching mimeType."""
    wanted = mime_type.lower()
    raw_type = payload.get("mimeType") or ""
    part_type = raw_type.split(";", 1)[0].strip().lower()
    if part_type == wanted:
        return payload
    for child in payload.get("parts") or []:
        if isinstance(child, dict):
            found = find_part(child, mime_type)
            if found is not None:
                return found
    return None


def decode_base64url(data: str) -> str:
    """Decode Gmail's padding-stripped base64url part body into UTF-8 text."""
    padded = data.replace("-", "+").replace("_", "/")
    padded += "=" * ((4 - (len(padded) % 4)) % 4)
    return base64.b64decode(padded).decode("utf-8", errors="replace")


def _decode_qp_bytes(text: str) -> bytes:
    joined = _SOFT_BREAK_PATTERN.sub("", text)
    out = bytearray()
    i = 0
    length = len(joined)
    while i < length:
        if (
            joined[i] == "="
            and i + 2 < length
            and _HEX2_PATTERN.fullmatch(joined[i + 1 : i + 3])
        ):
            out.append(int(joined[i + 1 : i + 3], 16))
            i += 3
        else:
            out.extend(joined[i].encode("utf-8"))
            i += 1
    return bytes(out)


def decode_quoted_printable(text: str) -> str:
    """RFC 2045 quoted-printable decode with soft line-break joining first."""
    return _decode_qp_bytes(text).decode("utf-8", errors="replace")


def _safe_charset(charset: str) -> str:
    try:
        codecs.lookup(charset)
        return charset
    except LookupError:
        return "utf-8"


def decode_rfc2047(header: str) -> str:
    """Decode RFC 2047 encoded words (B and Q forms) in an email header."""

    def _replace(match: re.Match[str]) -> str:
        charset = _safe_charset(match.group(1))
        encoding = match.group(2).upper()
        payload = match.group(3)
        if encoding == "B":
            padded = payload + "=" * ((4 - (len(payload) % 4)) % 4)
            return base64.b64decode(padded).decode(charset, errors="replace")
        return _decode_qp_bytes(payload.replace("_", " ")).decode(charset, errors="replace")

    return _ENCODED_WORD_PATTERN.sub(_replace, header)


def _strip_tags(html: str) -> str:
    text = _BR_TAG.sub("\n", html)
    text = _CLOSING_P_TAG.sub("\n", text)
    text = _ANY_TAG.sub("", text)
    return (
        text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
    )


def get_header(payload: dict[str, Any], name: str) -> str:
    """Case-insensitive lookup of a MIME header value."""
    wanted = name.lower()
    for header in payload.get("headers") or []:
        if isinstance(header, dict) and str(header.get("name", "")).lower() == wanted:
            return str(header.get("value", ""))
    return ""


def extract_plain_body(payload: dict[str, Any]) -> Optional[str]:
    """Extract readable body text from a Gmail message payload, preferring text/plain."""
    plain = find_part(payload, "text/plain")
    if plain:
        data = (plain.get("body") or {}).get("data")
        if data:
            return decode_quoted_printable(decode_base64url(data))

    html = find_part(payload, "text/html")
    if html:
        data = (html.get("body") or {}).get("data")
        if data:
            return _strip_tags(decode_quoted_printable(decode_base64url(data)))

    return None


def is_addable(kind: str) -> bool:
    """Only `clean` and `flagged` lines may become expenses."""
    return kind in ("clean", "flagged")


def looks_transactional(body: str) -> bool:
    """Detect euro amounts in Kontowecker mail that failed parsing (deafness signal)."""
    return bool(_EURO_AMOUNT.search(body))


def parse_kontowecker_email(
    sender: str,
    subject: str,
    body: str,
) -> Optional[list[SparkasseLine]]:
    """Parse a Sparkasse Kontowecker transaction mail into typed lines.

    Returns `None` when the envelope gate does not match (not a transaction alert),
    or a list (possibly empty) when the mail passed the envelope gate.
    """
    if parseaddr(sender)[1].strip().lower() != KONTOWECKER_SENDER:
        return None

    subject_match = _SUBJECT_PATTERN.search(subject)
    if not subject_match:
        return None

    promised = int(subject_match.group(1))

    all_lines = [line.strip() for line in re.split(r"\r?\n", body)]
    header_at = next(
        (idx for idx, line in enumerate(all_lines) if _HEADER_MARKER.search(line)),
        -1,
    )
    candidates = all_lines[header_at + 1 :] if header_at >= 0 else all_lines

    lines: list[SparkasseLine] = []
    for raw in candidates:
        match = _LINE_PATTERN.fullmatch(raw)
        if not match:
            continue

        counterparty = match.group(1).strip()
        if _BALANCE_LABEL.fullmatch(counterparty):
            continue

        signed = match.group(2).strip()
        unsigned = signed[1:] if signed[:1] in ("+", "-") else signed
        amount = parse_german_amount(unsigned)
        if amount is None:
            continue

        if _ADVANZIA_MARKER.search(counterparty):
            kind: LineKind = "settlement"
        elif signed.startswith("-"):
            kind = "clean"
        else:
            kind = "incoming"

        lines.append(
            SparkasseLine(
                kind=kind,
                counterparty=counterparty,
                amount=amount,
                raw=raw,
            )
        )

    if len(lines) != promised:
        reason = f"Die Betreffzeile nennt {promised}, gelesen wurden {len(lines)}."
        return [
            SparkasseLine(
                kind="flagged",
                counterparty=line.counterparty,
                amount=line.amount,
                raw=line.raw,
                reason=reason,
            )
            if line.kind == "clean"
            else line
            for line in lines
        ]

    return lines
