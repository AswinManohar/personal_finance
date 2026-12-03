"""Unit tests for api.gmail.parser and api.gmail.crypto."""

from __future__ import annotations

import base64
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from cryptography.fernet import Fernet
import pytest

from api.gmail.crypto import (
    GmailConfigError,
    decrypt_token,
    encrypt_token,
    load_gmail_oauth_config,
    sign_oauth_state,
    verify_oauth_state,
)
from api.gmail.parser import (
    KONTOWECKER_SENDER,
    decode_base64url,
    decode_quoted_printable,
    decode_rfc2047,
    extract_plain_body,
    find_part,
    is_addable,
    looks_transactional,
    parse_german_amount,
    parse_kontowecker_email,
)


def _b64url(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode("utf-8")).rstrip(b"=").decode("ascii")


REAL_BODY_QP = "\n".join(
    [
        "Guten Tag,",
        "",
        "auf dem Konto *1234 wurden folgende Ums=C3=A4tze verbucht:",
        "",
        "Mustermann: -1,00 EUR",
        "",
        "Neuer Saldo: 614,93 EUR",
        "",
        "Mit freundlichen Gr=C3=BC=C3=9Fen",
        "Ihre Sparkasse",
    ]
)

REAL_BODY_DECODED = "\n".join(
    [
        "Guten Tag,",
        "",
        "auf dem Konto *1234 wurden folgende Umsätze verbucht:",
        "",
        "Mustermann: -1,00 EUR",
        "",
        "Neuer Saldo: 614,93 EUR",
        "",
        "Mit freundlichen Grüßen",
        "Ihre Sparkasse",
    ]
)

REAL_TREE = {
    "mimeType": "multipart/mixed",
    "parts": [
        {
            "mimeType": "multipart/related",
            "parts": [
                {
                    "mimeType": "text/plain; charset=utf-8",
                    "body": {"data": _b64url(REAL_BODY_QP)},
                }
            ],
        }
    ],
}

SUBJECT_ONE = "Ihr Umsatzwecker: 1 neuer Umsatz"


def _batch_body(lines: list[str]) -> str:
    return "\n".join(
        [
            "Guten Tag,",
            "",
            "auf dem Konto *1234 wurden folgende Umsätze verbucht:",
            "",
            *lines,
            "",
            "Neuer Saldo: 614,93 EUR",
            "",
            "Mit freundlichen Grüßen",
            "Ihre Sparkasse",
        ]
    )


# --- MIME decoding ------------------------------------------------------------


def test_find_part_walks_nested_multiparts():
    part = find_part(REAL_TREE, "text/plain")
    assert part is not None
    assert part["body"]["data"] == _b64url(REAL_BODY_QP)
    assert find_part(REAL_TREE, "text/html") is None
    assert find_part({"mimeType": "TEXT/PLAIN", "body": {"data": "x"}}, "text/plain") is not None


def test_decode_base64url_handles_unpadded_utf8():
    encoded = _b64url("Umsätze: -12,34 EUR")
    assert decode_base64url(encoded) == "Umsätze: -12,34 EUR"


def test_decode_quoted_printable_joins_soft_breaks_before_hex_decode():
    wrapped = "SEHR LANGER ZAHLUNGSEMPFAENGER GMBH UND CO KG BERL=\r\nIN: -12,34 EUR"
    assert (
        decode_quoted_printable(wrapped)
        == "SEHR LANGER ZAHLUNGSEMPFAENGER GMBH UND CO KG BERLIN: -12,34 EUR"
    )
    assert decode_quoted_printable("abc=\ndef") == "abcdef"
    assert decode_quoted_printable("Ums=C3=A4tze Gr=C3=BC=C3=9Fen") == "Umsätze Grüßen"
    # Soft break splitting a multi-byte UTF-8 sequence must still decode cleanly.
    assert decode_quoted_printable("Ums=C3=\r\n=A4tze") == "Umsätze"
    assert decode_quoted_printable("a\r\nb") == "a\r\nb"


def test_decode_rfc2047_decodes_q_and_b_forms():
    assert (
        decode_rfc2047("=?UTF-8?Q?Ihr_Umsatzwecker=3A_2_neue_Ums=C3=A4tze?=")
        == "Ihr Umsatzwecker: 2 neue Umsätze"
    )
    assert decode_rfc2047("=?UTF-8?B?VW1zw6R0emU=?=") == "Umsätze"
    assert decode_rfc2047(SUBJECT_ONE) == SUBJECT_ONE
    assert decode_rfc2047("=?UTF-8?Q?a=C3=A4?= and =?UTF-8?Q?b=C3=B6?=") == "aä and bö"


def test_extract_plain_body_unwraps_nested_tree_and_falls_back_to_html():
    extracted = extract_plain_body(REAL_TREE)
    assert extracted is not None
    assert "Mustermann: -1,00 EUR" in extracted
    assert "folgende Umsätze verbucht:" in extracted

    html_only = {
        "mimeType": "multipart/related",
        "parts": [
            {
                "mimeType": "text/html",
                "body": {"data": _b64url("<p>Mustermann: -1,00 EUR</p><br/>Neuer Saldo: 10,00 EUR")},
            }
        ],
    }
    html_text = extract_plain_body(html_only)
    assert html_text is not None
    assert "Mustermann: -1,00 EUR" in html_text
    assert "<p>" not in html_text

    assert extract_plain_body({"mimeType": "image/png", "body": {"data": "x"}}) is None


# --- German amount 1000x guard ------------------------------------------------


def test_parse_german_amount_1000x_guard():
    assert parse_german_amount("1,00") == 1.0
    assert parse_german_amount("11,89") == 11.89
    assert parse_german_amount("1.234,56") == 1234.56
    assert parse_german_amount("1234,56") == 1234.56
    # Refuses English thousands/decimals and single decimal to prevent 1000x errors.
    assert parse_german_amount("1,234.56") is None
    assert parse_german_amount("12.34") is None
    assert parse_german_amount("12,5") is None
    assert parse_german_amount("1.23,45") is None
    assert parse_german_amount("not-a-number") is None


# --- Sparkasse Kontowecker parser ---------------------------------------------


def test_parse_kontowecker_real_message_and_excludes_neuer_saldo():
    lines = parse_kontowecker_email(
        f"Kontowecker <{KONTOWECKER_SENDER}>",
        SUBJECT_ONE,
        REAL_BODY_DECODED,
    )
    assert lines is not None
    assert len(lines) == 1
    assert lines[0].kind == "clean"
    assert lines[0].counterparty == "Mustermann"
    assert lines[0].amount == 1.0
    assert lines[0].raw == "Mustermann: -1,00 EUR"

    # Neuer Saldo excluded by label even above transactions.
    above_body = "\n".join(
        [
            "auf dem Konto *1234 wurden folgende Umsätze verbucht:",
            "Neuer Saldo: 614,93 EUR",
            "EDEKA: -20,00 EUR",
        ]
    )
    above_lines = parse_kontowecker_email(KONTOWECKER_SENDER, SUBJECT_ONE, above_body)
    assert above_lines is not None
    assert len(above_lines) == 1
    assert above_lines[0].counterparty == "EDEKA"
    assert above_lines[0].amount == 20.0


def test_parse_kontowecker_envelope_and_counterparty_colon():
    assert parse_kontowecker_email("phish@example.com", SUBJECT_ONE, REAL_BODY_DECODED) is None
    assert (
        parse_kontowecker_email(
            "noreply@kontowecker.de <attacker@evil.com>",
            SUBJECT_ONE,
            REAL_BODY_DECODED,
        )
        is None
    )
    assert (
        parse_kontowecker_email(
            "noreply@kontowecker.de.evil.com",
            SUBJECT_ONE,
            REAL_BODY_DECODED,
        )
        is None
    )
    valid_display = parse_kontowecker_email(
        "Sparkasse Kontowecker <noreply@kontowecker.de>",
        SUBJECT_ONE,
        REAL_BODY_DECODED,
    )
    assert valid_display is not None
    assert len(valid_display) == 1
    assert (
        parse_kontowecker_email(KONTOWECKER_SENDER, "Ihr Saldowecker: Kontostand", REAL_BODY_DECODED)
        is None
    )

    lines = parse_kontowecker_email(
        KONTOWECKER_SENDER,
        SUBJECT_ONE,
        _batch_body(["FIRMA: ABT 4: -9,99 EUR"]),
    )
    assert lines is not None
    assert lines[0].counterparty == "FIRMA: ABT 4"
    assert lines[0].amount == 9.99


def test_parse_kontowecker_incoming_and_advanzia_settlement_not_addable():
    body = _batch_body(
        [
            "ARBEITGEBER GMBH: +2.400,00 EUR",
            "UNKLAR: 42,00 EUR",
            "ADVANZIA BANK S.A.: -487,32 EUR",
            "ADVANZIA BANK S.A.: +20,00 EUR",
        ]
    )
    lines = parse_kontowecker_email(
        KONTOWECKER_SENDER,
        "Ihr Umsatzwecker: 4 neue Umsätze",
        body,
    )
    assert lines is not None
    assert [line.kind for line in lines] == ["incoming", "incoming", "settlement", "settlement"]
    assert lines[0].amount == 2400.0
    assert all(not is_addable(line.kind) for line in lines)
    assert is_addable("clean") is True
    assert is_addable("flagged") is True


def test_parse_kontowecker_subject_count_mismatch_flags_clean_lines_only():
    body = _batch_body(
        [
            "EDEKA: -20,00 EUR",
            "ARBEITGEBER GMBH: +2.400,00 EUR",
            "ADVANZIA BANK S.A.: -100,00 EUR",
            "SHOP: -1,234.56 EUR",  # rejected by 1000x guard -> count mismatch!
        ]
    )
    lines = parse_kontowecker_email(
        KONTOWECKER_SENDER,
        "Ihr Umsatzwecker: 4 neue Umsätze",
        body,
    )
    assert lines is not None
    assert len(lines) == 3
    assert [line.kind for line in lines] == ["flagged", "incoming", "settlement"]
    assert lines[0].reason is not None and "4" in lines[0].reason and "3" in lines[0].reason
    assert lines[1].reason is None
    assert lines[2].reason is None


def test_looks_transactional_deafness_signal():
    assert looks_transactional("irgendwas 12,34 EUR irgendwas") is True
    assert looks_transactional("Betrag EUR 49,90 abgebucht") is True
    assert looks_transactional("Ihr Kontoauszug liegt bereit.") is False


# --- Crypto & OAuth state -----------------------------------------------------


def test_fernet_encrypt_decrypt_and_bad_key():
    key_a = Fernet.generate_key().decode("ascii")
    key_b = Fernet.generate_key().decode("ascii")

    ct = encrypt_token("1//0g-refresh-token-secret", key_a)
    assert "refresh-token-secret" not in ct
    assert decrypt_token(ct, key_a) == "1//0g-refresh-token-secret"

    with pytest.raises(ValueError):
        decrypt_token(ct, key_b)

    with pytest.raises(GmailConfigError):
        encrypt_token("secret", "not-a-valid-fernet-key")


def test_oauth_state_signing_verification_expiry_and_tampering():
    key = Fernet.generate_key().decode("ascii")
    state = sign_oauth_state({"user_key": "u1", "owner": "partner", "return_to": ""}, key)
    decoded = verify_oauth_state(state, key, max_age_seconds=600)
    assert decoded["user_key"] == "u1"
    assert decoded["owner"] == "partner"

    # Tampered signature or payload must fail.
    payload_part, sig_part = state.split(".")
    bad_sig = ("A" if sig_part[0] != "A" else "B") + sig_part[1:]
    with pytest.raises(ValueError):
        verify_oauth_state(f"{payload_part}.{bad_sig}", key)

    tampered_payload = _b64url('{"iat":9999999999,"owner":"me","user_key":"other"}')
    with pytest.raises(ValueError):
        verify_oauth_state(f"{tampered_payload}.{sig_part}", key)

    # Expired state must fail.
    expired_state = sign_oauth_state(
        {"user_key": "u1", "owner": "me", "iat": int(time.time()) - 900},
        key,
    )
    with pytest.raises(ValueError, match="expired"):
        verify_oauth_state(expired_state, key, max_age_seconds=600)


def test_load_gmail_oauth_config_env(monkeypatch):
    for var in (
        "GOOGLE_OAUTH_CLIENT_ID",
        "GOOGLE_OAUTH_CLIENT_SECRET",
        "GOOGLE_OAUTH_REDIRECT_URI",
        "GMAIL_TOKEN_ENCRYPTION_KEY",
    ):
        monkeypatch.delenv(var, raising=False)
    assert load_gmail_oauth_config() is None

    key = Fernet.generate_key().decode("ascii")
    monkeypatch.setenv("GOOGLE_OAUTH_CLIENT_ID", "cid")
    monkeypatch.setenv("GOOGLE_OAUTH_CLIENT_SECRET", "csecret")
    monkeypatch.setenv("GOOGLE_OAUTH_REDIRECT_URI", "https://app.example/api/gmail/oauth/callback")
    monkeypatch.setenv("GMAIL_TOKEN_ENCRYPTION_KEY", key)

    cfg = load_gmail_oauth_config()
    assert cfg is not None
    assert cfg.client_id == "cid"
    assert cfg.encryption_key == key
