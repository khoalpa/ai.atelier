"""Starting the AI service records the models in use without losing saved settings."""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from services.ai.runtime import configuration

class StartUpTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory(prefix='atelier-startup-');self.addCleanup(folder.cleanup)
        self.file=Path(folder.name)/'workspace/config.json';self.file.parent.mkdir()

    def start(self,while_loading=None):
        """Load the settings, let something happen during the slow imports, then finish starting."""
        with patch.object(configuration,'CONFIG_FILE',self.file):
            with patch.object(configuration,'LOCAL_CONFIG',configuration.load_local_config()),contextlib.redirect_stdout(io.StringIO()) as output:
                if while_loading:while_loading()
                configuration.mark_model_config_applied()
        return output.getvalue()

    def save(self,**settings):self.file.write_text(json.dumps(settings,ensure_ascii=False),encoding='utf-8')
    def saved(self):return json.loads(self.file.read_text(encoding='utf-8'))

    def test_a_restart_applies_the_saved_choice(self):
        self.save(featureModels={'inpainting':'big-lama'},modelRestartRequired=True)
        self.start()
        self.assertEqual(self.saved()['featureModels'],{'inpainting':'big-lama'})
        self.assertIs(self.saved()['modelRestartRequired'],False)
        self.assertIn('inpaintModel',self.saved()['modelAppliedPaths'])

    def test_a_first_start_creates_the_file(self):
        self.start()
        self.assertIs(self.saved()['modelRestartRequired'],False)

    def test_a_model_chosen_while_starting_is_kept_and_still_needs_a_restart(self):
        self.save(featureModels={'inpainting':'old'},modelRestartRequired=False)
        self.start(lambda:self.save(featureModels={'inpainting':'new'},modelRestartRequired=True,modelChangedAt='now'))
        self.assertEqual(self.saved()['featureModels'],{'inpainting':'new'})
        self.assertEqual(self.saved()['modelChangedAt'],'now')
        self.assertIs(self.saved()['modelRestartRequired'],True)

    def test_settings_saved_by_windows_powershell_are_read(self):
        # It starts a UTF-8 file with a byte order mark.
        self.file.write_text('{"chromaModel":"D:/Mô hình/chroma"}',encoding='utf-8-sig')
        self.start()
        self.assertEqual(self.saved()['chromaModel'],'D:/Mô hình/chroma')

    def test_a_file_with_a_mistake_is_left_for_the_user_to_repair(self):
        for text in ('{"featureModels":{"inpainting":"big-lama"},}','[]'):
            with self.subTest(text):
                self.file.write_text(text,encoding='utf-8')
                output=self.start()
                self.assertEqual(self.file.read_text(encoding='utf-8'),text)
                self.assertIn('config.json',output)

if __name__=='__main__':unittest.main()
