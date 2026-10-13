`classic-cloudtrail.json` preserves the structural shapes (including nulls, field names,
array cardinality, event names, HTTP status and error codes) from a read-only CloudTrail
lookup of the development pool, 9 October 2026 12:00–10 October 00:30 UTC.
All identifiers, timestamps, account information and request values were replaced with
synthetic values. No original passwords, codes, tokens, IP addresses or usernames are
included. In particular, Login_Error_POST had HTTP 302 with no errorCode; ResetPassword_POST
had HTTP 302 without a subject. Three failed Mfa_POST entries carried an
errorMessage with HTTP 302 and no errorCode; their error text is replaced, and
the normalizer records only the presence of the failure signal. Neither a redirect nor a neighboring event proves a
successful password replacement or identifies its actor.

API HTTP-200 credential cases in tests are synthetic positive-evidence examples, not
claims that live recovery/password/MFA acceptance has been demonstrated.
