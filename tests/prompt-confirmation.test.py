from helpers.ai_source import read_source
"""Check prompt preview and confirmed overrides without model loading."""
import ast
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
tree = ast.parse(read_source(root / 'ai_service.py', encoding='utf-8'))
names = {'build_inpaint_instruction', 'build_inpaint_negative_prompt', 'resolve_inpaint_prompts'}
nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
nodes += [n for n in tree.body if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'INPAINT_TARGETS' for t in n.targets)]
from services.ai.prompting.catalog import prompt_text, prompt_template
scope = {'ROOT': root, 'prompt_text': prompt_text, 'prompt_template': prompt_template}
exec(compile(ast.Module(body=nodes, type_ignores=[]), '<prompts>', 'exec'), scope)
resolve = scope['resolve_inpaint_prompts']
body = {'removalTarget': 'glasses', 'fillMode': 'background', 'prompt': 'Remove glasses.', 'negativePrompt': 'blur, BLUR'}
from services.ai.prompting.processing_modes import processing_mode_prompt
surface = processing_mode_prompt(root, 'base_layer').strip()
studio = {**body, 'fillMode': 'base_layer', 'fillInstruction': surface}
assembled = resolve(studio)['prompt']
assert surface in assembled
assert resolve({**studio, 'confirmedPrompts': {'prompt': assembled, 'negativePrompt': ''}})['prompt'] == assembled
for mismatch in ({'fillMode': 'reconstruct_body'}, {'fillMode': ''}):
    try:
        resolve({**studio, **mismatch})
        raise AssertionError('Mismatched fill mode accepted')
    except ValueError:
        pass
exact = {'prompt': ' Blue vase. ', 'negativePrompt': ' blur, BLUR '}
assert resolve({**studio, 'confirmedPrompts': exact}) == {**exact, 'generatedNegativePrompt': ''}
preview = resolve(body)
draft = {**body, 'previewPrompt': 'Keep the vase.', 'negativePrompt': 'orange dots, Orange dots'}
merged = resolve(draft)
assert merged['prompt'] == draft['previewPrompt']
assert merged['negativePrompt'] == merged['generatedNegativePrompt'] + ', orange dots'
assert merged['generatedNegativePrompt']
assert resolve(draft, 'flux')['negativePrompt'] == ''
assert resolve({**draft, 'confirmedPrompts': exact})['negativePrompt'] == exact['negativePrompt']
assert preview['prompt'].count('Remove glasses.') == 1
assert preview['negativePrompt'].split(', ').count('blur') == 1
for architecture in ('sdxl', 'sd35', 'flux'):
    assert resolve(body, architecture)['prompt'] == preview['prompt']
    final = resolve({**body, 'confirmedPrompts': {'prompt': ' User edited final ', 'negativePrompt': ''}}, architecture)
    assert final['prompt'] == ' User edited final '
    assert final['negativePrompt'] == ''
for invalid in ({}, {'prompt': ' ', 'negativePrompt': ''}, 'text', {'prompt': 'ok', 'negativePrompt': None}):
    try:
        resolve({**body, 'confirmedPrompts': invalid})
        raise AssertionError('Invalid confirmation accepted')
    except ValueError:
        pass
print('OK: preview composition, model parity, exact confirmed overrides and validation.')
from services.ai.prompting.catalog import task_prompt
scope['task_prompt'] = task_prompt
change = {'processingMode':'outfit-description', 'prompt':'a green jacket', 'negativePrompt':'duplicate jacket'}
replacement = resolve(change)
assert 'a green jacket' in replacement['prompt']
assert replacement['negativePrompt'] == 'duplicate jacket'
assert resolve({**change, 'negativePrompt':''})['negativePrompt'] == ''
assert resolve({**change, 'confirmedPrompts':{'prompt':'blue coat','negativePrompt':''}})['prompt'] == 'blue coat'

from services.ai.prompting.removal_negative import TARGETS, MODES, COMMON, compose
assert len(TARGETS) == 49 and len(MODES) == 3
outputs = set()
for preset, residuals in TARGETS.items():
    for mode, defects in MODES.items():
        case = dict(body, removalTarget="custom", removalPreset=preset, fillMode=mode,
                    negativePrompt=COMMON + ", GHOST OUTLINES, test artifact")
        result = resolve(case)
        value = result["negativePrompt"]
        assert value.startswith(residuals + ", " + defects)
        assert value == result["generatedNegativePrompt"] + ", test artifact"
        assert ("distorted anatomy" in value) == (mode == "reconstruct_body")
        assert ("broken patterns" in value) == (mode == "base_layer")
        assert ("broken perspective" in value) == (mode == "background")
        assert "test artifact" in compose(preset, mode, True, value)
        outputs.add(value)
assert len(outputs) == 147
print("OK: 147 distinct removal negatives, deduplication and retry composition.")
