UPDATE outbound.pick_task
SET issue_posted = true
WHERE status = 'COMPLETE';
