# Runtime start scheduler

`Scheduler::new(parallel, queued, queue_wait)` bounds total admitted starts to
`parallel + queued`. `Scheduler::new_fair` lets trusted orchestration code set
the per-owner pending limit explicitly. The default pending limit is one
quarter of total capacity, rounded up. Workers dequeue one item per owner in
round-robin order.

Caller waits have independent bounds: the existing constructors permit at most
384 current callers globally and 64 result waiters per project, including the
first caller and duplicates. `new_bounded(parallel, queued, queue_wait,
per_owner, max_waiters, max_project_waiters)` lets trusted code configure these
limits (1–10 000 global, 1–global per project). Worker parallelism is capped at64 and total admitted capacity at10 000 to reject accidental unbounded worker spawning. Every caller takes a global
permit before its first await, so even state-lock admission is bounded. A
project permit is taken only after checking owner identity. Exhaustion returns
`QueueFull` and does not enqueue another operation. Under global overload this
generic refusal may occur before the owner-conflict check.

Waiter permits are separate from accepted-work capacity. Timeout, disconnect or
task cancellation releases only that caller's permits; the admitted Docker
operation continues holding its worker/queue capacity. A new caller may join
it within the waiter bounds. Project waiter pools are weakly registered and
pruned; a later wake cannot reset a project's bound while older result waiters
still hold permits. `waiters()` provides a count for trusted health telemetry.
The gateway must still limit sockets and request bodies independently.

Use `start_for(authenticated_owner_id, project_id, caller_wait, operation)` from
trusted backend code. The queue key is the project, so only callers for the
same owner join an existing operation; a different owner receives a generic
conflict. A start operation must recheck project authorization, durable desired
state, Docker identity and resource capacity after dequeue and immediately
before changing Docker state. The scheduler itself does not authorize users or
call Docker.

The caller deadline covers worker initialization, state lock acquisition and
waiting for the result. Expiry before admission returns `QueueTimeout` and
leaves no job. After admission, `WaitTimeout` means the outcome is uncertain.
Caller timeout and cancellation do not cancel already accepted work. Queue
expiration removes work before it starts and sends a generic timeout result.
Dropping the final `Scheduler` handle closes the executor: an active operation
is allowed to finish, then pending operations are rejected and idle workers
exit. The `start` convenience method uses a shared anonymous owner and is only
for compatibility in tests; runtime code must call `start_for`.

```sh
cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-scheduler
```
