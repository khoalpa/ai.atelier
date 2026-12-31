"""Check real local tokenizers on representative editing inputs without loading weights."""
import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from services.ai.catalog.preview import token_preview
from services.ai.prompting.catalog import read_catalog, task_prompt

catalog = read_catalog()
cases = {
    'outfit-description': {'description':'a navy linen jacket with two brass buttons'},
    'anatomy.correction': {'part':'left hand', 'goal':'Relax the fingers around the handle'},
    'skin.retouch': {},
    'makeup.render': {'prompt':'Red lipstick on the lips only'},
    'idm.person': {'description':'a pleated emerald dress'},
    'idm.garment': {'description':'a pleated emerald dress'},
    'outpaint': {},
    'qwen.depth': {},
    'character.render': {'subjects':'One adult', 'actions':' holding a book', 'details':'Left wrist relaxed.'},
}
records = []
for task, values in cases.items():
    prompt = task_prompt(task, **values)
    negative = task_prompt(task, 'negative') if 'negative' in catalog['tasks'][task] else ''
    for model in ('realvisxl-v3-inpaint','sd35-medium','qwen-image-controlnet-inpainting'):
        result = token_preview(root,dict(modelId=model,prompt=prompt,negativePrompt=negative))
        records.append(dict(task=task,model=model,valid=result['withinLimits'],encoders=result['encoders']))
        if not result['withinLimits']:
            print(task, model, [(e['tokens'],e['limit']) for e in result['encoders']])
guard = catalog['components']['build_inpaint_instruction.strict_inpainting_mode_modify_only_the_area']
for name, preset in catalog['presets'].items():
    for mode, spec in catalog['processingModes'].items():
        prompt = ' '.join([preset['prompt'], spec['prompt'], guard])
        for model in ('realvisxl-v3-inpaint', 'sd35-medium'):
            result = token_preview(root, dict(modelId=model, prompt=prompt))
            records.append(dict(task=name, mode=mode, model=model, valid=result['withinLimits'], encoders=result['encoders']))
            if not result['withinLimits']:
                print(name, mode, model, result['encoders'][0]['tokens'])
output = root / 'workspace/diagnostics/prompt-quality-ab-v3/edit-token-checks.json'
output.parent.mkdir(exist_ok=True, parents=True)
output.write_text(json.dumps(records,indent=2), encoding='utf-8')
print(sum(r['valid'] for r in records), 'of', len(records), 'tokenizer checks passed')
sys.exit(int(any(not r['valid'] for r in records)))
