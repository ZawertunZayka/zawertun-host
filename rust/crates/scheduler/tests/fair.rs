use uuid::Uuid;
use zawertun_scheduler::fair::{FairQueue, PushError};

#[test]
fn interleaves_owners_and_bounds_one_owners_backlog() {
    let a = Uuid::from_u128(1);
    let b = Uuid::from_u128(2);
    let c = Uuid::from_u128(3);
    let mut queue = FairQueue::new(5, 3).unwrap();
    for item in [1, 2, 3] {
        queue.push(a, item).unwrap();
    }
    assert_eq!(queue.push(a, 4), Err(PushError::OwnerFull(4)));
    queue.push(b, 10).unwrap();
    queue.push(c, 20).unwrap();
    assert_eq!(queue.push(c, 21), Err(PushError::Full(21)));
    assert_eq!(queue.len(), 5);
    assert_eq!(queue.pop(), Some((a, 1)));
    assert_eq!(queue.pop(), Some((b, 10)));
    assert_eq!(queue.pop(), Some((c, 20)));
    assert_eq!(queue.pop(), Some((a, 2)));
    assert_eq!(queue.pop(), Some((a, 3)));
    assert_eq!(queue.pop(), None);
    assert!(queue.is_empty());
    queue.push(b, 11).unwrap();
    assert_eq!(queue.pop(), Some((b, 11)));
}

#[test]
fn invalid_limits_are_rejected() {
    assert!(FairQueue::<()>::new(0, 1).is_none());
    assert!(FairQueue::<()>::new(1, 0).is_none());
    assert!(FairQueue::<()>::new(1, 2).is_none());
}
