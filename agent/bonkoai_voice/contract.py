"""Wire contract shared with the Rust engine and the React app.

Rust serves these JSON bodies. React never calls Rust directly: it renders
`SessionState` messages published on the LiveKit text topic `bonkoai.tree`,
and it may send `Command` messages on `bonkoai.command`.
"""

from __future__ import annotations

TREE_TOPIC = "bonkoai.tree"
COMMAND_TOPIC = "bonkoai.command"
STATUS_TOPIC = "bonkoai.status"

# Facts the mock graph collects. The Rust engine may add more; the voice
# agent treats fact ids as opaque strings.
FACT_ACTIVITY = "activity"
FACT_COMMITMENT = "commitment"
FACT_REVENUE = "annual_revenue_eur"
FACT_VAT_OPTION = "vat_option"
FACT_NAME = "full_name"
FACT_ADDRESS = "business_address"
