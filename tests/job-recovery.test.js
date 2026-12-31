const test = require('node:test');
const assert = require('node:assert/strict');
const createJobs = require('../apps/web/core/jobs');

function setup(t) {
  const storage = new Map();
  const nodes = {};
  const originalFetch = global.fetch;
  global.window = {};
  global.localStorage = {
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  };
  const jobs = createJobs({$: id => nodes[id] ??= {}, setMessage() {}}).bindings;
  jobs.renderActivity = state => { jobs.activityState = state; };
  jobs.connectJobStream = () => {};
  t.after(() => {
    jobs.setActiveJob('');
    global.fetch = originalFetch;
    delete global.window;
    delete global.localStorage;
  });
  return {jobs, storage, nodes};
}

test('restore survives outage and releases a missing job after reconnect', async t => {
  const {jobs, storage, nodes} = setup(t);
  jobs.setActiveJob('old', {restoring:true});
  global.fetch = async () => { throw Error('offline'); };
  await assert.rejects(jobs.pollJobStatus(), /offline/);
  jobs.applyJobState({ok:true, jobId:'old', disconnected:true});
  assert.equal(storage.get('activeJobId'), 'old');
  global.fetch = async () => ({ok:true, json:async () => ({ok:true, jobId:'old', status:'unknown'})});
  await jobs.pollJobStatus();
  assert.equal(jobs.activeJobId, '');
  assert.equal(storage.size, 0);
  assert.ok(nodes.jobProgress.hidden);
  assert.ok(nodes.cancelJobButton.disabled);
});

test('unknown during submission does not discard a new job', t => {
  const {jobs} = setup(t);
  jobs.setActiveJob('new');
  jobs.applyJobState({ok:true, jobId:'new', status:'unknown'});
  assert.equal(jobs.activeJobId, 'new');
});

test('late settlement preserves the next job and its controls', async t => {
  const {jobs, storage, nodes} = setup(t);
  jobs.setActiveJob('old');
  const response = Promise.withResolvers();
  global.fetch = () => response.promise;
  const pending = jobs.settleJob('old');
  jobs.setActiveJob('new');
  response.resolve({ok:true, json:async () => ({ok:true, jobId:'old', status:'completed'})});
  await pending;
  assert.equal(jobs.activityState.jobId, 'new');
  assert.equal(storage.get('activeJobId'), 'new');
  assert.equal(nodes.cancelJobButton.disabled, false);
  assert.equal(nodes.jobProgress.hidden, false);
});
