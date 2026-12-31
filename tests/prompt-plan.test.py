"""The dialog and the model call share one definition of every prompt."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from services.ai.prompting import clothing_guard, confirmation as c
from services.ai.runtime.tracing import prompt_history, run_traced, traced_pipeline_call
from services.ai.tasks import prompt_plan as plans
from services.ai.tasks.outpaint import outpaint_prompt_steps
from services.ai.tasks.tryon import tryon_prompt_steps
from services.ai.features.makeup.comparison import child_confirmation

SAFETY = c.safety_clause()


def confirm(steps, **edits):
    texts = {step['id']: dict(prompt=step['prompt'], negativePrompt=step['negativePrompt']) for step in steps}
    for key, changes in edits.items():
        texts[key].update(changes)
    return dict(version=1, steps=texts)


class Pipe:
    """Stand-in for a text-to-image pipeline; records what would reach the model."""
    def __init__(self):
        self.calls = []

    def __call__(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(images=['image'])


class Confirmation(unittest.TestCase):
    def test_edit_replaces_text_only_for_this_request(self):
        step = c.define('main', 'Ảnh', 'a chair', 'blur')
        self.assertEqual(c.resolve({}, step), ('a chair', 'blur'))
        body = {'confirmedPrompts': confirm([step], main=dict(prompt='a red chair', negativePrompt=''))}
        self.assertEqual(c.resolve(body, step), ('a red chair', ''))
        self.assertEqual(step['prompt'], 'a chair')

    def test_missing_step_is_named(self):
        step = c.define('seam', 'Làm liền đường ghép', 'blend')
        with self.assertRaisesRegex(ValueError, 'Làm liền đường ghép'):
            c.resolve({'confirmedPrompts': confirm([c.define('main', 'Ảnh', 'x')])}, step)

    def test_locked_text_cannot_change(self):
        step = c.define('main', 'Cố định', 'fixed text', locked=True)
        self.assertEqual(c.resolve({'confirmedPrompts': confirm([step])}, step), ('fixed text', ''))
        with self.assertRaisesRegex(ValueError, 'cố định'):
            c.resolve({'confirmedPrompts': confirm([step], main=dict(prompt='other'))}, step)

    def test_safety_sentence_survives_an_edit(self):
        step = c.define('main', 'Xóa vật thể', 'Remove the outfit, ' + SAFETY + '. Continue the wall.')
        editable, clause = c.split_safety(step['prompt'])
        self.assertEqual(clause, SAFETY)
        self.assertNotIn(SAFETY.casefold(), editable.casefold())
        prompt, _ = c.resolve({'confirmedPrompts': confirm([step], main=dict(prompt='Remove the coat'))}, step)
        self.assertTrue(prompt.startswith('Remove the coat'))
        self.assertIn(SAFETY.rstrip('.').casefold(), prompt.casefold())
        plain = c.define('main', 'Ảnh', 'a chair')
        self.assertEqual(c.resolve({'confirmedPrompts': confirm([plain])}, plain)[0], 'a chair')

    def test_malformed_confirmations_are_refused(self):
        entry = dict(prompt='x', negativePrompt='')
        for value in [dict(version=2, steps=dict(main=entry)), dict(version=1, steps={}), dict(version=1, steps=[]),
                      dict(version=1, steps=dict(main=dict(prompt=' ', negativePrompt=''))),
                      dict(version=1, steps=dict(main=dict(prompt='x'))),
                      dict(version=1, steps=dict(main=dict(prompt='x' * 16001, negativePrompt='')))]:
            with self.assertRaises(ValueError):
                c.confirmed_steps({'confirmedPrompts': value})

    def test_saved_jobs_keep_the_older_shape(self):
        body = {'confirmedPrompts': dict(prompt='old text', negativePrompt='')}
        self.assertIsNone(c.confirmed_steps(body))
        self.assertEqual(c.confirmed_main(body, c.define('main', 'Ảnh', 'new text')), ('old text', ''))
        c.enforce(body, dict(prompt='anything'))


class Gate(unittest.TestCase):
    def run_call(self, body, **kwargs):
        pipe = Pipe()
        def task(request, env):
            traced_pipeline_call(pipe, **kwargs)
            return prompt_history()
        with patch('services.ai.prompting.limits.validate_prompt_limits', return_value=None):
            return pipe, run_traced(task, body, {})

    def test_only_confirmed_text_reaches_the_model(self):
        body = {'confirmedPrompts': confirm([c.define('main', 'Ảnh', 'a chair', 'blur')])}
        pipe, history = self.run_call(body, prompt='a chair', negative_prompt='blur')
        self.assertEqual(len(pipe.calls), 1)
        self.assertEqual(history[0]['prompts']['prompt'], 'a chair')
        for wrong in [dict(prompt='a table'), dict(prompt='a chair', negative_prompt='noise'), dict(prompt=['a chair', 'a table'])]:
            with self.assertRaisesRegex(RuntimeError, 'khác với prompt đã xác nhận'):
                self.run_call(body, **wrong)

    def test_encoded_text_must_name_its_source(self):
        body = {'confirmedPrompts': confirm([c.define('main', 'Ảnh', 'a chair')])}
        with self.assertRaisesRegex(RuntimeError, 'mã hóa'):
            self.run_call(body, prompt_embeds=object())
        pipe, history = self.run_call(body, prompt_embeds=object(), _prompt_texts=dict(prompt='a chair'))
        self.assertNotIn('_prompt_texts', pipe.calls[0])
        self.assertEqual(history[0]['prompts']['prompt'], 'a chair')

    def test_flux_overview_must_come_from_confirmed_text(self):
        body = {'confirmedPrompts': confirm([c.define('main', 'Ảnh', 'Remove the lamp. Continue the wall.')])}
        c.enforce(body, dict(prompt='Remove the lamp.', prompt_2='Remove the lamp. Continue the wall.'))
        with self.assertRaises(RuntimeError):
            c.enforce(body, dict(prompt='Another lamp.', prompt_2='Remove the lamp. Continue the wall.'))

    def test_benchmarks_without_confirmation_still_run(self):
        pipe, _ = self.run_call({}, prompt='benchmark text')
        self.assertEqual(len(pipe.calls), 1)


class Plans(unittest.TestCase):
    def setUp(self):
        encoder = lambda text: [dict(name='T5', kind='t5', prompt=text, tokens=len(text.split()), limit=8, negativeTokens=None)]
        # Token files are optional on a test machine; everything else is the real assembly.
        for patcher in (patch.object(plans, 'token_preview', side_effect=lambda root, body: dict(encoders=encoder(body['prompt']))),
                        patch.object(plans, 'preview_encoder_prompts', side_effect=lambda path, architecture, prompt, *rest: encoder(prompt))):
            patcher.start()
            self.addCleanup(patcher.stop)

    def ids(self, task, **request):
        return [step['id'] for step in plans.prompt_plan(dict(task=task, request=request))['steps']]

    def test_every_task_lists_its_steps(self):
        full = dict(prompt='sea', seamRepair=True, detailPass=True, materialRefine=True)
        finishing = ['outpaint.seam.background', 'outpaint.seam.garment', 'outpaint.detail', 'outpaint.material']
        self.assertEqual(self.ids('outpaint', **full), ['outpaint', *finishing])
        self.assertEqual(self.ids('outpaint', runMode='layout', **full), ['outpaint'])
        self.assertEqual(self.ids('outpaint', runMode='refine', **full), finishing)
        self.assertEqual(self.ids('tryon', modelId='idm-vton', garmentDescription='red dress'), ['idm.person', 'idm.garment', 'seam'])
        self.assertEqual(self.ids('anatomy-inpaint', bodyPart='right_hand', intent='repair'), ['main'])
        self.assertEqual(self.ids('adetailer'), ['main'])
        self.assertEqual(self.ids('makeup', renderer='ai', faceIndex=0), ['main'])
        self.assertEqual(self.ids('enhance', method='skin-ai', sampleId='x'), ['main'])
        styles = [dict(id=name, name=name, settings=dict(style='natural', renderer=kind)) for name, kind in (('a', 'ai'), ('b', 'color'))]
        self.assertEqual(self.ids('makeup-compare', faceIndex=0, comparisonStyles=styles), ['style.a'])

    def test_tasks_without_text_open_no_dialog(self):
        for task, request in [('inpaint', dict(removalEngine='local')), ('tryon', dict(modelId='catvton', generativeRefine=False)),
                              ('makeup', dict(renderer='color', faceIndex=0)), ('enhance', dict(method='light')), ('enhance', dict(method='ai2x'))]:
            self.assertEqual(self.ids(task, **request), [], task)

    def test_unknown_tasks_and_unchecked_body_parts_are_refused(self):
        for body in [dict(task='nope', request={}), dict(task='inpaint'), dict(task='anatomy-inpaint', request=dict(bodyPart='auto'))]:
            with self.assertRaises(ValueError):
                plans.prompt_plan(body)

    def test_plan_reports_the_edited_text_and_its_tokens(self):
        first = plans.prompt_plan(dict(task='outpaint', request=dict(prompt='sea', runMode='layout')))['steps']
        edited = confirm(first, outpaint=dict(prompt='a quiet beach'))
        step = plans.prompt_plan(dict(task='outpaint', request=dict(prompt='sea', runMode='layout', confirmedPrompts=edited)))['steps'][0]
        self.assertTrue(step['prompt'].startswith('a quiet beach'))
        self.assertGreaterEqual(step['encoders'][0]['tokens'], 3)
        self.assertNotEqual(first[0]['prompt'], step['prompt'])

    def restore_plan(self, **request):
        entry = dict(id='powerpaint-v2-1', name='PowerPaint', path='models/powerpaint', architecture='powerpaint')
        with patch.object(plans, 'inpaint_model_entry', return_value=entry), patch.object(plans, 'detect_inpaint_architecture', return_value='powerpaint'):
            step, = plans.prompt_plan(dict(task='inpaint', request=dict(modelId='powerpaint-v2-1', fillMode='restore_person', **request)))['steps']
        return step

    def test_restored_person_text_can_be_edited_and_keeps_the_clothes(self):
        first = self.restore_plan()
        self.assertFalse(first['locked'])
        self.assertTrue(first['truncates'])
        self.assertEqual(first['prompt'], first['editPrompt'])
        self.assertIn(clothing_guard.PROMPT, first['safetyText'])
        edited = self.restore_plan(confirmedPrompts=confirm([first], main=dict(prompt='A red wool coat with brass buttons.', negativePrompt='')))
        self.assertEqual(edited['prompt'], clothing_guard.PROMPT + ' A red wool coat with brass buttons.')
        self.assertEqual(edited['negativePrompt'], clothing_guard.NEGATIVE)
        # The run receives the text returned by the plan and must send exactly that.
        again = self.restore_plan(confirmedPrompts=confirm([edited]))
        self.assertEqual((again['prompt'], again['negativePrompt']), (edited['prompt'], edited['negativePrompt']))

    def test_restored_person_text_cannot_undress(self):
        first = self.restore_plan()
        for prompt in ['a nude person', 'topless', 'bare torso, soft light', 'person without clothes', 'Remove her shirt.', 'sheer blouse', 'khỏa thân']:
            with self.assertRaisesRegex(ValueError, 'giữ nguyên trang phục', msg=prompt):
                self.restore_plan(confirmedPrompts=confirm([first], main=dict(prompt=prompt)))
        for negative in ['clothes', 'blur, (shirt:1.5)', 'opaque fabric']:
            with self.assertRaisesRegex(ValueError, 'Negative prompt', msg=negative):
                self.restore_plan(confirmedPrompts=confirm([first], main=dict(negativePrompt=negative)))
        for prompt in ['Continue the coat without changing the outfit.', 'Do not remove the shirt.', 'Linen shirt, no nudity.', 'sheer scarf over a wool coat']:
            self.restore_plan(confirmedPrompts=confirm([first], main=dict(prompt=prompt, negativePrompt='changed outfit, wrinkled shirt, blur')))

    def test_catalog_text_for_a_restored_person_keeps_the_clothes(self):
        with patch('services.ai.models.removal.restoration_prompts', return_value=dict(prompt='A linen suit.', negativePrompt='blur')):
            step = self.restore_plan()
        self.assertTrue(step['prompt'].startswith(clothing_guard.PROMPT))
        self.assertTrue(step['negativePrompt'].startswith(clothing_guard.NEGATIVE))

    def test_navy_insert_text_can_be_edited(self):
        entry = dict(id='x', name='X', path='models/x', architecture='sdxl')
        request = dict(modelId='x', processingMode='outfit-description', opaqueNavyInsert=True, prompt='an opaque navy top')
        with patch.object(plans, 'inpaint_model_entry', return_value=entry), patch.object(plans, 'detect_inpaint_architecture', return_value='sdxl'):
            step, = plans.prompt_plan(dict(task='inpaint', request=request))['steps']
        self.assertFalse(step['locked'])
        self.assertEqual(step['safetyText'], SAFETY)


class StepEdits(unittest.TestCase):
    def test_each_outpaint_pass_has_its_own_text(self):
        steps = [step for step in outpaint_prompt_steps(dict(prompt='sea', seamRepair=True, detailPass=True)) if step['used']]
        body = {'confirmedPrompts': confirm(steps, **{'outpaint.detail': dict(prompt='fine sand', negativePrompt='text')})}
        resolved = {step['id']: c.resolve(body, step) for step in steps}
        self.assertTrue(resolved['outpaint.detail'][0].startswith('fine sand'))
        self.assertEqual(resolved['outpaint.detail'][1], 'text')
        self.assertIn('sea', resolved['outpaint'][0])

    def test_tryon_lists_the_same_texts_it_sends(self):
        steps = tryon_prompt_steps(dict(modelId='idm-vton', category='upper_body', garmentDescription='red linen shirt', generativeRefine=False))
        self.assertTrue(all('red linen shirt' in step['prompt'] for step in steps))
        self.assertEqual([step['supportsNegative'] for step in steps], [True, False])
        self.assertEqual(tryon_prompt_steps(dict(modelId='catvton', generativeRefine=False)), [])

    def test_compared_styles_use_their_own_confirmation(self):
        entry = dict(id='a', settings=dict(renderer='ai'))
        body = {'confirmedPrompts': dict(version=1, steps={'style.a': dict(prompt='soft', negativePrompt=''), 'style.b': dict(prompt='bold', negativePrompt='')})}
        self.assertEqual(child_confirmation(body, entry)['steps'], dict(main=dict(prompt='soft', negativePrompt='')))
        self.assertIsNone(child_confirmation(body, dict(id='c', settings=dict(renderer='color'))))
        with self.assertRaises(ValueError):
            child_confirmation(body, dict(id='c', settings=dict(renderer='ai')))


if __name__ == '__main__':
    unittest.main()
