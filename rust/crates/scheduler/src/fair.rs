//! Bounded round-robin admission primitive for a future single runtime owner.
//! The current `Scheduler` still uses FIFO worker permits. Callers must not
//! claim per-user fairness until they drive starts through this queue.
use std::collections::{HashMap, VecDeque};
use uuid::Uuid;

#[derive(Debug, PartialEq, Eq)]
pub enum PushError<T> {
    Full(T),
    OwnerFull(T),
}

/// Each dequeue selects at most one item per owner before visiting another
/// owner that was queued at the time. Limits include queued items only;
/// running operations require a separate bound and resource reservation.
pub struct FairQueue<T> {
    capacity: usize,
    per_owner: usize,
    len: usize,
    order: VecDeque<Uuid>,
    queues: HashMap<Uuid, VecDeque<T>>,
}

impl<T> FairQueue<T> {
    pub fn new(capacity: usize, per_owner: usize) -> Option<Self> {
        if capacity == 0 || per_owner == 0 || per_owner > capacity {
            return None;
        }
        Some(Self {
            capacity,
            per_owner,
            len: 0,
            order: VecDeque::new(),
            queues: HashMap::new(),
        })
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn push(&mut self, owner: Uuid, item: T) -> Result<(), PushError<T>> {
        if self.len == self.capacity {
            return Err(PushError::Full(item));
        }
        let queue = self.queues.entry(owner).or_default();
        if queue.len() == self.per_owner {
            return Err(PushError::OwnerFull(item));
        }
        if queue.is_empty() {
            self.order.push_back(owner);
        }
        queue.push_back(item);
        self.len += 1;
        Ok(())
    }

    pub fn pop(&mut self) -> Option<(Uuid, T)> {
        let owner = self.order.pop_front()?;
        let queue = self.queues.get_mut(&owner).expect("queue owner is indexed");
        let item = queue.pop_front().expect("indexed owner has a pending item");
        if queue.is_empty() {
            self.queues.remove(&owner);
        } else {
            self.order.push_back(owner);
        }
        self.len -= 1;
        Some((owner, item))
    }

    /// Remove one queued item without changing the order of other owners.
    pub fn remove(&mut self, owner: Uuid, matches: impl FnMut(&T) -> bool) -> Option<T> {
        let queue = self.queues.get_mut(&owner)?;
        let position = queue.iter().position(matches)?;
        let item = queue.remove(position)?;
        self.len -= 1;
        if queue.is_empty() {
            self.queues.remove(&owner);
            self.order.retain(|queued_owner| *queued_owner != owner);
        }
        Some(item)
    }
}
