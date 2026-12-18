"""Per-session immutable email drafts. A send can only consume a shown draft."""

from dataclasses import asdict, dataclass
import re
from uuid import uuid4


class DraftError(Exception):
    pass


@dataclass(frozen=True)
class EmailDraft:
    draft_id: str
    to: str
    subject: str
    body: str

    def preview(self) -> dict[str, str]:
        return {'type': 'draft', **asdict(self)}


class EmailDrafts:
    def __init__(self) -> None:
        self._pending: EmailDraft | None = None

    def create(self, to: str, subject: str, body: str) -> EmailDraft:
        to, subject, body = to.strip(), subject.strip(), body.strip()
        if not re.fullmatch(r'[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+', to):
            raise DraftError('Provide one valid recipient email address.')
        if not subject or not body:
            raise DraftError('The draft needs a subject and body.')
        if any(c in to + subject for c in '\r\n'):
            raise DraftError('Recipient and subject must each be one line.')
        draft = EmailDraft(uuid4().hex, to, subject, body)
        self._pending = draft
        return draft

    def consume(self, draft_id: str, user_confirmation: str) -> EmailDraft:
        if not self._pending or self._pending.draft_id != draft_id:
            raise DraftError('No matching pending draft in this session. Show a new draft first.')
        confirmation = user_confirmation.casefold().strip().rstrip('.!?')
        allowed = {
            'yes', 'yes please', 'send', 'send it', 'send this email',
            'yes send it', 'yes, send it', 'confirm', 'confirmed',
            'ja', 'ja bitte', 'senden', 'abschicken', 'ja senden',
            'ja, senden', 'ja bitte senden', 'ja, bitte senden',
            'ja abschicken', 'ja, abschicken', 'passt, senden',
        }
        if confirmation not in allowed:
            raise DraftError('Ask for explicit confirmation of the displayed draft before sending.')
        draft = self._pending
        # Consume BEFORE the network call: never duplicate mail after an uncertain send.
        self._pending = None
        return draft
