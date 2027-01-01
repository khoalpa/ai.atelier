"""Keep the clothes on a person when the restore-person text is edited."""
import re

# First in the prompt: PowerPaint drops the end of a long text.
PROMPT = ''
NEGATIVE = ''
NOTICE = f'{PROMPT} · Negative: {NEGATIVE}'

_ITEM = r''
_OWNER = r''
_NEGATED = re.compile(r'', re.I)
_BARE = re.compile(r'', re.I)
_CLOTHES = re.compile(rf'', re.I)
_DEFECT = re.compile(r'', re.I)


def guard(prompt, negative):
    """Return the text to send, or refuse it. Guarded text passes through unchanged."""
    prompt, negative = prompt.strip(), negative.strip()

    return prompt, negative
