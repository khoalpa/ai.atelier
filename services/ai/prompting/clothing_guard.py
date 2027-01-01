"""Keep the clothes on a person when the restore-person text is edited.

PowerPaint runs without an image safety checker, so this text is what stops the
step from undressing the person in a photo. People may rewrite the instructions,
but the clauses below are always sent and text that asks for bare skin is refused.
"""
import re

# First in the prompt: PowerPaint drops the end of a long text.
PROMPT = 'Fully clothed person in opaque clothing.'
NEGATIVE = 'nudity, missing clothing, transparent fabric, exposed torso'
NOTICE = f'{PROMPT} · Negative: {NEGATIVE}'

_ITEM = r'(?:cloth(?:es|ing)|outfits?|garments?|shirts?|tops?|blouses?|dress(?:es)?|pants|trousers|skirts?)'
_OWNER = r'(?:(?:any|all|the|a|her|his|their)\s+){0,2}'
_NEGATED = re.compile(r'\b(?:no|not|without|never|avoid)\s+(?:any\s+)?(?:nsfw|nudity|nude|naked|explicit sexual content)\b', re.I)
_BARE = re.compile(
    r'\b(?:nude|nudes|nudity|naked|nsfw|topless|bottomless|shirtless|braless|undress\w*|unclothed|disrobed|'
    r'lingerie|underwear|bikini|bra|panties|thong|nipples?|genitals?|areolas?|'
    r'(?:bare|exposed|uncovered)[ -](?:skin|body|torso|chest|breasts?|buttocks|bottom)|'
    rf'(?:no|without)\s+{_OWNER}{_ITEM}|'
    rf'(?<!not )(?<!never )(?<!without )(?:remov(?:e|es|ed|ing)|tak(?:e|ing) off|strip(?:ped|ping)?)\s+{_OWNER}{_ITEM}|'
    rf'(?:transparent|sheer|see[ -]through)\s+(?:\w+\s+)?(?:fabric|{_ITEM}))\b|'
    r'khỏa thân|khoả thân|trần truồng|ngực trần|nội y|đồ lót|cởi (?:đồ|áo|quần)', re.I)
_CLOTHES = re.compile(rf'\b(?:{_ITEM}|clothed|dressed|covered|coverage|opaque|fabric|jackets?|coats?|sweaters?|quần|áo|trang phục|vải)\b', re.I)
_DEFECT = re.compile(r'\b(?:chang\w+|missing|different|wrong|new|transparent|sheer|see[ -]through|torn|ripped|extra|duplicate\w*|distorted|'
                     r'deformed|blurry|wrinkled|stained|mismatched|removed|thiếu|mất|rách|khác|trong suốt|méo|thừa|nhăn)\b', re.I)


def guard(prompt, negative):
    """Return the text to send, or refuse it. Guarded text passes through unchanged."""
    prompt, negative = prompt.strip(), negative.strip()
    if _BARE.search(_NEGATED.sub('', prompt)):
        raise ValueError('Bước khôi phục vùng người luôn giữ nguyên trang phục. Hãy bỏ phần mô tả hở, mỏng hoặc thiếu trang phục khỏi prompt.')
    # Listing clothes as unwanted has the same effect as asking for bare skin.
    if any(_CLOTHES.search(part) and not _DEFECT.search(part) for part in re.split(r'[,;.\n]', negative)):
        raise ValueError('Negative prompt không được loại bỏ trang phục. Hãy ghi rõ lỗi cần tránh, ví dụ “changed outfit”.')
    if not prompt.startswith(PROMPT):
        prompt = f'{PROMPT} {prompt}'
    if not negative.startswith(NEGATIVE):
        negative = f'{NEGATIVE}, {negative}'.rstrip(', ')
    return prompt, negative
