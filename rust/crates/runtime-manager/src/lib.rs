//! Read-only, project-scoped experimental Docker inspector.
//!
//! This service is not the Docker broker or an authorization server. It must
//! never be exposed to tenants. The caller must enforce project access and
//! provide the owner's independently verified UUID. Docker state is advisory;
//! it must not be used by itself as authorization or a resource reservation.
mod activity;
pub mod approved_intent;
pub mod budget;
pub mod commands;
pub mod companion_profile;
pub mod control;
pub mod crash_fence;
pub mod discovery;
pub mod docker_transport;
pub mod fleet_profile;
pub mod http_bridge;
pub mod intent;
pub mod inventory;
pub mod native_audit;
pub mod network_profile;
pub mod php_audit;
pub mod php_profile;
mod process_guard;
pub mod recovery;
pub mod runtime_api;
pub mod startup;
pub mod supervisor;
pub mod terminal;
pub mod terminal_listener;
pub mod writer_lock;

use std::{sync::Arc, time::Duration};

use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use bollard::{models::ContainerInspectResponse, Docker};
use serde::Serialize;
use tokio::{sync::Semaphore, time::timeout};
use uuid::Uuid;

#[derive(Clone)]
pub struct Inspector {
    docker: Docker,
    slots: Arc<Semaphore>,
    timeout: Duration,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ProjectState {
    pub running: bool,
    pub status: String,
    pub exit_code: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InspectError {
    InvalidIdentity,
    Unavailable,
    Busy,
}

impl Inspector {
    pub fn new(docker: Docker) -> Self {
        Self {
            docker,
            slots: Arc::new(Semaphore::new(8)),
            timeout: Duration::from_secs(5),
        }
    }

    pub async fn project_state(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> Result<ProjectState, InspectError> {
        let _slot = self.slots.try_acquire().map_err(|_| InspectError::Busy)?;
        let name = format!("zh-p-{project}");
        let inspected = timeout(self.timeout, self.docker.inspect_container(&name, None))
            .await
            .map_err(|_| InspectError::Unavailable)?
            .map_err(|_| InspectError::Unavailable)?;
        validate_project(inspected, project, owner)
    }
}

/// Returns a deliberately minimal projection, never environment, mounts, or addresses.
fn validate_project(
    value: ContainerInspectResponse,
    project: Uuid,
    owner: Uuid,
) -> Result<ProjectState, InspectError> {
    let name = format!("/zh-p-{project}");
    if value.name.as_deref() != Some(name.as_str()) {
        return Err(InspectError::InvalidIdentity);
    }
    let labels = value
        .config
        .and_then(|config| config.labels)
        .ok_or(InspectError::InvalidIdentity)?;
    if labels.get("zawertun.project").map(String::as_str) != Some(project.to_string().as_str())
        || labels.get("zawertun.owner").map(String::as_str) != Some(owner.to_string().as_str())
    {
        return Err(InspectError::InvalidIdentity);
    }
    let state = value.state.ok_or(InspectError::Unavailable)?;
    let running = state.running.ok_or(InspectError::Unavailable)?;
    let status = state.status.ok_or(InspectError::Unavailable)?.to_string();
    if !matches!(
        status.as_str(),
        "created" | "running" | "paused" | "restarting" | "removing" | "exited" | "dead"
    ) {
        return Err(InspectError::Unavailable);
    }
    // Contradictory status must not silently look healthy.
    if running != matches!(status.as_str(), "running") {
        return Err(InspectError::Unavailable);
    }
    let exit_code = state.exit_code.ok_or(InspectError::Unavailable)?;
    Ok(ProjectState {
        running,
        status,
        exit_code,
    })
}

pub fn router(inspector: Inspector) -> Router {
    Router::new()
        .route("/v1/projects/{project}/owners/{owner}/state", get(state))
        .with_state(inspector)
}

async fn state(
    State(inspector): State<Inspector>,
    Path((project, owner)): Path<(String, String)>,
) -> Result<Json<ProjectState>, StatusCode> {
    let project = canonical_uuid(&project).ok_or(StatusCode::NOT_FOUND)?;
    let owner = canonical_uuid(&owner).ok_or(StatusCode::NOT_FOUND)?;
    inspector
        .project_state(project, owner)
        .await
        .map(Json)
        .map_err(|err| match err {
            InspectError::InvalidIdentity => StatusCode::NOT_FOUND,
            InspectError::Unavailable | InspectError::Busy => StatusCode::SERVICE_UNAVAILABLE,
        })
}

fn canonical_uuid(value: &str) -> Option<Uuid> {
    let id = Uuid::parse_str(value).ok()?;
    (id.to_string() == value).then_some(id)
}

pub mod trusted_fleet;
