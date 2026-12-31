"""AI Atelier: tasks.dispatch."""
from services.ai.runtime import metadata
from services.ai.runtime.configuration import JOBS_DIR
from services.ai.runtime.factory import task_context
from services.ai.runtime.jobs import update_job
from services.ai.runtime.tracing import run_traced
from services.ai.tasks.generate import chroma_generate, qwen_depth_generate, sd35_conditioned_generate, sdxl_conditioned_generate
from services.ai.tasks.inpaint import inpaint
from services.ai.tasks.outpaint import outpaint
from services.ai.tasks.tryon import batch_tryon, tryon


def dispatch_generation(route, body):
    if route == '/anatomy-inpaint':
        from services.ai.tasks.anatomy_inpaint import run
        return run(body, task_context())
    if route == '/tryon': return tryon(body)
    if route == '/batch-tryon': return batch_tryon(body)
    if route == '/inpaint': return inpaint(body)
    if route == '/outpaint': return outpaint(body)
    if route == '/chroma-generate': return chroma_generate(body)
    if route in ('/sd35-conditioned-generate','/sdxl-conditioned-generate'):
        raise ValueError('Tác vụ ControlNet dùng token CLIP đã bị loại vĩnh viễn.')
    if route == '/qwen-depth-generate': return qwen_depth_generate(body)
    if route == '/enhance':
        from services.ai.features.enhancement.service import enhance
        return run_traced(enhance, body, task_context())
    if route in ('/character-render', '/character-regenerate'):
        from services.ai.features.character.service import run
        from services.ai.features.character.workflow import regenerate
        return (regenerate if route.endswith('regenerate') else run)(body, task_context())
    if route in ('/makeup', '/makeup-compare'):
        if route == '/makeup-compare':
            from services.ai.features.makeup.comparison import run
        else:
            from services.ai.features.makeup.service import run
        return run_traced(run, body, task_context())
    raise ValueError('Loại tác vụ không được hỗ trợ.')


def resume_job(body: dict) -> dict:
    job_id = str(body.get("jobId", ""))[:80]
    safe_job_id = "".join(character for character in job_id if character.isalnum() or character in "-_")
    request_file = JOBS_DIR / f"{safe_job_id}.request.json"
    if not safe_job_id or not metadata.exists(request_file):
        raise ValueError("Tác vụ không có điểm kiểm tra để tiếp tục")
    request = metadata.read(request_file)
    if request.get('replayAllowed') is False or request.get('replayBlockedReason') == 'clip-text-policy':
        raise ValueError('Tác vụ lịch sử dùng token CLIP chỉ được xem, không thể chạy lại.')
    request.update(jobId=job_id, resume=True)
    if request.get('_route'):
        update_job(job_id, cancelRequested=False, status='running', startedAt=None, stage='preparing', completedSteps=0, error=None, response=None)
        return dispatch_generation(request['_route'], request)
    task_type = str(request.get("taskType") or "batch-tryon")
    if task_type == "character":
        from services.ai.features.character.service import run
        update_job(job_id, cancelRequested=False, status="running", error=None, results=[])
        return run(request, task_context())
    if task_type == "makeup":
        if request.get("comparisonStyles"):
            from services.ai.features.makeup.comparison import run
        else:
            from services.ai.features.makeup.service import run
        update_job(job_id, cancelRequested=False, status="running", error=None, results=[])
        return run_traced(run, request, task_context())
    if task_type == "enhance":
        from services.ai.features.enhancement.service import enhance
        update_job(job_id, cancelRequested=False, status="running", error=None, results=[])
        return run_traced(enhance, request, task_context())
    if task_type == "outpaint":
        update_job(job_id, cancelRequested=False, status="running", error=None)
        return outpaint(request)
    if task_type in ("inpaint", "anatomy-inpaint"):
        # Diffusion schedulers cannot safely resume from an arbitrary latent step.
        # Restore verified variants and restart the unfinished seed.
        update_job(job_id, cancelRequested=False, status="running", stage="inpaint-validating",
                   resumable=True, error=None,
                   _event={"type":"job.resumed", "message":"Đang kiểm tra các phương án Inpainting đã lưu"})
        if task_type == "anatomy-inpaint":
            from services.ai.tasks.anatomy_inpaint import run
            return run(request, task_context())
        return inpaint(request)
    update_job(job_id, cancelRequested=False, status="running", error=None)
    return batch_tryon(request)
