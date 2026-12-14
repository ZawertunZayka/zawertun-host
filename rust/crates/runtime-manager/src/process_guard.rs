//! An additional veto at stop time, never an authorization or lease source.
//! Only the approved one-worker nginx and ondemand PHP-FPM image is supported.
//! Request no arguments or environment. Never log tenant process names.
use crate::control::ControlError;
use bollard::{models::ContainerTopResponse, query_parameters::TopOptionsBuilder, Docker};
use std::time::Duration;

pub(crate) async fn check(docker: &Docker, id: &str, pid: Option<i64>) -> Result<(), ControlError> {
    let root = pid.filter(|p| *p > 1).ok_or(ControlError::NeedsReconcile)?;
    let options = TopOptionsBuilder::default()
        .ps_args("-eo pid,ppid,comm")
        .build();
    let top = tokio::time::timeout(
        Duration::from_secs(5),
        docker.top_processes(id, Some(options)),
    )
    .await
    .map_err(|_| ControlError::DockerUnavailable)?
    .map_err(|_| ControlError::DockerUnavailable)?;
    if idle(&top, root) {
        Ok(())
    } else {
        Err(ControlError::ActiveLeases)
    }
}

fn idle(top: &ContainerTopResponse, root: i64) -> bool {
    let (Some(titles), Some(rows)) = (&top.titles, &top.processes) else {
        return false;
    };
    if titles != &["PID", "PPID", "COMMAND"] || rows.len() != 3 {
        return false;
    }
    let mut seen = [0; 3];
    for row in rows {
        let [pid, parent, name] = row.as_slice() else {
            return false;
        };
        let (Ok(pid), Ok(parent)) = (pid.parse::<i64>(), parent.parse::<i64>()) else {
            return false;
        };
        if pid <= 1 || parent < 0 || pid == parent || seen.contains(&pid) {
            return false;
        }
        let role = match name.as_str() {
            "nginx" if pid == root => 0,
            "nginx" if parent == root => 1,
            "php-fpm" if parent == root => 2,
            _ => return false,
        };
        if seen[role] != 0 {
            return false;
        }
        seen[role] = pid;
    }
    !seen.contains(&0)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> ContainerTopResponse {
        serde_json::from_value(serde_json::json!({
            "Titles":["PID","PPID","COMMAND"],
            "Processes":[["13","10","php-fpm"],["10","9","nginx"],["11","10","nginx"]]
        }))
        .unwrap()
    }
    #[test]
    fn only_a_complete_idle_tree_matches() {
        let top = sample();
        assert!(idle(&top, 10));
        assert!(!idle(&top, 11));
        for (row, col, value) in [
            (0, 0, "11"),
            (0, 1, "9"),
            (0, 2, "nginx"),
            (2, 2, "sh"),
            (1, 0, "bad"),
            (1, 1, "10"),
        ] {
            let mut changed = sample();
            changed.processes.as_mut().unwrap()[row][col] = value.to_owned();
            assert!(!idle(&changed, 10));
        }
        let mut missing = sample();
        missing.processes.as_mut().unwrap().pop();
        assert!(!idle(&missing, 10));
        let mut unknown = sample();
        unknown.titles = None;
        assert!(!idle(&unknown, 10));
    }
    #[test]
    fn extra_worker_or_orphan_vetoes_stop_even_with_a_familiar_name() {
        for name in ["php-fpm", "nginx", "sleep", "sh"] {
            let mut top = sample();
            top.processes
                .as_mut()
                .unwrap()
                .push(vec!["20".into(), "10".into(), name.into()]);
            assert!(!idle(&top, 10));
        }
    }
}
