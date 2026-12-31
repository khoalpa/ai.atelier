"""Hold a job to the prompt text a person saw and confirmed.

A task describes each text it may send with ``define``. The plan endpoint lists
those definitions, and the run passes the same definitions through ``resolve``,
so the dialog and the model call cannot drift apart.

``confirmedPrompts`` in a request has one of two shapes:

* ``{version, steps: {id: {prompt, negativePrompt}}}`` lists every step. Any
  other text reaching the model stops the job.
* ``{prompt, negativePrompt}`` comes from jobs saved before prompt plans. It
  covers the main step only and keeps its previous behaviour.

A request without ``confirmedPrompts`` (benchmarks, direct API calls) is not checked.
"""
import re

VERSION = 1
TEXT_KEYS = tuple(name + suffix for name in ('prompt', 'negative_prompt') for suffix in ('', '_2', '_3', '_garment'))


def define(step_id, label, prompt, negative='', *, condition='', locked=False, supports_negative=True, guard=None, guard_text=''):
    """Describe one text a task may send.

    Locked steps are shown but never edited. ``guard(prompt, negative)`` returns an
    edited text with its fixed clauses, or refuses it; ``guard_text`` tells the person.
    """
    return dict(id=step_id, label=label, condition=condition, locked=locked, prompt=prompt,
                negativePrompt=negative if supports_negative else '', supportsNegative=supports_negative,
                guard=guard, guardText=guard_text)


def confirmed_pair(entry):
    if (not isinstance(entry, dict) or not isinstance(entry.get('prompt'), str) or not entry['prompt'].strip()
            or not isinstance(entry.get('negativePrompt'), str)):
        raise ValueError('Prompt xác nhận không hợp lệ')
    if max(len(entry['prompt']), len(entry['negativePrompt'])) > 16000:
        raise ValueError('Prompt xác nhận quá dài; tối đa 16000 ký tự.')
    return entry['prompt'], entry['negativePrompt']


def confirmed_steps(body):
    """Return the confirmed steps, or None when the request has no step-by-step confirmation."""
    value = body.get('confirmedPrompts') if isinstance(body, dict) else None
    if not isinstance(value, dict) or 'steps' not in value:
        return None
    steps = value['steps']
    if value.get('version') != VERSION or not isinstance(steps, dict) or not steps:
        raise ValueError('Prompt xác nhận không hợp lệ')
    for entry in steps.values():
        confirmed_pair(entry)
    return steps


def safety_clause():
    from .catalog import content_safety
    return content_safety()['exclusions'].strip()


def _contains(text, clause):
    return bool(clause) and clause.casefold() in text.casefold()


def split_safety(text):
    """Separate the fixed content-safety sentence from the text a person may edit."""
    clause = safety_clause()
    if not _contains(text, clause):
        return text, ''
    rest = re.sub(r'[ \t,;]*' + re.escape(clause), '', text, flags=re.IGNORECASE).strip().lstrip('.,; ')
    return (rest, clause) if rest else (text, clause)


def with_safety(text):
    clause = safety_clause()
    if not clause or _contains(text, clause):
        return text
    return text.rstrip().rstrip('.,;') + ', ' + clause.rstrip('.') + '.'


def resolve(body, step):
    """Return the exact (prompt, negative prompt) to send for one step."""
    steps = confirmed_steps(body)
    if steps is None:
        return step['prompt'], step['negativePrompt']
    if step['id'] not in steps:
        raise ValueError(f"Bước “{step['label']}” chưa có trong lần xác nhận này. Hãy xác nhận lại prompt rồi chạy.")
    prompt, negative = confirmed_pair(steps[step['id']])
    if step['locked']:
        if (prompt.strip(), negative.strip()) != (step['prompt'].strip(), step['negativePrompt'].strip()):
            raise ValueError(f"Nội dung cố định của bước “{step['label']}” đã khác lúc xác nhận. Hãy xác nhận lại prompt rồi chạy.")
        return step['prompt'], step['negativePrompt']
    if step['guard'] and (prompt.strip(), negative.strip()) != (step['prompt'].strip(), step['negativePrompt'].strip()):
        prompt, negative = step['guard'](prompt, negative)
    # The safety sentence is shown separately and cannot be dropped by an edit.
    if _contains(step['prompt'], safety_clause()):
        prompt = with_safety(prompt)
    return prompt, negative if step['supportsNegative'] else ''


def confirmed_main(body, step):
    """Resolve a single-step task, including confirmations saved before prompt plans."""
    confirmed = body.get('confirmedPrompts')
    if confirmed is not None and confirmed_steps(body) is None:
        return confirmed_pair(confirmed)
    return resolve(body, step)


def current_body():
    """Return the request of the running task, for helpers that only receive images."""
    from services.ai.runtime.tracing import prompt_trace_context
    context = prompt_trace_context.get()
    return context['body'] if context else {}


def enforce(body, kwargs):
    """Stop before inference when a model call carries text that nobody confirmed."""
    steps = confirmed_steps(body)
    if steps is None:
        return
    approved = set()
    for entry in steps.values():
        prompt, negative = confirmed_pair(entry)
        approved.update((prompt.strip(), with_safety(prompt).strip(), negative.strip()))
    def texts(key):
        value = kwargs.get(key)
        return [str(item).strip() for item in (value if isinstance(value, (list, tuple)) else [value]) if item]
    complete = [text for text in texts('prompt_2') if text in approved]
    for key in TEXT_KEYS:
        for text in texts(key):
            # FLUX also receives a short CLIP overview cut from the confirmed T5 text.
            overview = key == 'prompt' and any(source.startswith(text.rstrip('.')) for source in complete)
            if text and text not in approved and not overview:
                raise RuntimeError('Nội dung sắp gửi tới model khác với prompt đã xác nhận nên tác vụ đã dừng. Hãy xác nhận lại rồi chạy.')
    embedded = any(value is not None for key, value in kwargs.items() if key in ('prompt_embeds', 'negative_prompt_embeds'))
    if embedded and not texts('prompt'):
        raise RuntimeError('Không đối chiếu được prompt đã mã hóa với nội dung đã xác nhận nên tác vụ đã dừng.')
