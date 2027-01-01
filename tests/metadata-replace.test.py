"""Windows refuses to replace a file while another process has it open, even for reading.

The local API reads workspace/jobs/*.json whenever the page lists jobs, so saving
a job has to outlast such a reader.
"""
import contextlib
import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from services.ai.runtime import jobs, metadata

READER='''import sys,time
with open(sys.argv[1],'rb'):
    print('open',flush=True)
    time.sleep(float(sys.argv[2]))
'''

@contextlib.contextmanager
def reader(file,seconds):
    """Keep the file open in another process, starting before the body runs."""
    process=subprocess.Popen([sys.executable,'-c',READER,str(file),str(seconds)],stdout=subprocess.PIPE,text=True)
    try:
        if process.stdout.readline().strip()!='open':raise AssertionError('the reader did not start')
        yield
    finally:
        process.kill();process.wait();process.stdout.close()

@unittest.skipUnless(sys.platform=='win32','only Windows locks a file against replacement')
class ReplaceTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory(prefix='atelier-replace-');self.addCleanup(folder.cleanup)
        self.directory=Path(folder.name)/'workspace/jobs'
        self.file=self.directory/'job.json'
        metadata.write(self.file,{'jobId':'job','status':'running'})

    def leftovers(self):
        return [path.name for path in self.directory.iterdir() if path.name!='job.json']

    def test_write_outlasts_a_short_reader(self):
        with reader(self.file,.3):
            metadata.write(self.file,{'jobId':'job','status':'completed'})
        self.assertEqual(metadata.read(self.file)['status'],'completed')
        self.assertEqual(self.leftovers(),[])

    def test_job_progress_is_saved_while_the_job_list_is_read(self):
        with patch.object(jobs,'JOBS_DIR',self.directory),patch.object(jobs,'jobs',{}),reader(self.file,.3):
            jobs.update_job('job',status='running',stage='removing')
        self.assertEqual(json.loads(self.file.read_text(encoding='utf-8'))['stage'],'removing')

    def test_write_gives_up_when_the_file_stays_open(self):
        with reader(self.file,30):
            started=time.monotonic()
            with self.assertRaises(PermissionError) as caught:
                metadata.write(self.file,{'jobId':'job','status':'completed'})
            elapsed=time.monotonic()-started
        self.assertEqual(caught.exception.winerror,5)
        self.assertGreater(elapsed,.5)
        self.assertLess(elapsed,5)
        self.assertEqual(metadata.read(self.file)['status'],'running')
        self.assertEqual(self.leftovers(),[])

if __name__=='__main__':unittest.main()
