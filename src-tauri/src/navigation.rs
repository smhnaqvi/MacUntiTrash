use crate::engine::View;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

const MAX_RECENT: usize = 12;
// Count entries and their hard-link/omission records. The root is pinned separately.
const MAX_UNITS: usize = 40_000;

struct Pending {
    id: u64,
    path: PathBuf,
    cancel: Arc<AtomicBool>,
    loaded: Option<View>,
}

#[derive(Default)]
pub struct Navigation {
    root: Option<View>,
    recent: VecDeque<(usize, View)>,
    pending: Option<Pending>,
    latest: u64,
}

impl Navigation {
    pub fn invalidate(&mut self) {
        self.cancel();
        self.latest = 0;
        self.recent.clear();
        self.root = None;
    }

    pub fn refresh(&mut self, old: &View, next: &View) {
        if old.app_id.is_some() || old.folder == old.root {
            self.invalidate();
            return;
        }
        let unchanged = old.same_listing(next);
        self.cancel();
        self.recent.retain(|(_, v)| {
            !v.folder.starts_with(&old.folder) && (unchanged || !old.folder.starts_with(&v.folder))
        });
        // The startup overview represents the completed Scan Mac. Only an explicit
        // root scan replaces it; returning from a child must never walk the disk.
        if !unchanged && old.root != Path::new("/") {
            self.root = None;
        }
    }

    pub fn cancel(&mut self) {
        if let Some(pending) = self.pending.take() {
            pending.cancel.store(true, Ordering::Relaxed);
        }
    }

    pub fn cancel_request(&mut self, id: u64) {
        self.latest = self.latest.max(id);
        if self.pending.as_ref().is_some_and(|p| p.id == id) {
            self.cancel();
        }
    }

    // Preparation never grants access to a new view or changes the displayed session.
    pub fn begin(
        &mut self,
        current: &View,
        path: &Path,
        id: u64,
    ) -> Result<Option<Arc<AtomicBool>>, String> {
        if id <= self.latest {
            return Err("Folder request superseded.".into());
        }
        self.latest = id;
        self.cancel();
        current.check_destination(path)?;
        let cached = self
            .root
            .iter()
            .chain(self.recent.iter().map(|(_, v)| v))
            .any(|v| v.folder == path && v.current_folder_identity());
        if !cached && path == Path::new("/") {
            return Err("The startup overview is unavailable. Run Scan Mac again.".into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        self.pending = Some(Pending {
            id,
            path: path.into(),
            cancel: cancel.clone(),
            loaded: None,
        });
        Ok((!cached).then_some(cancel))
    }

    pub fn finish_load(&mut self, id: u64, view: View) -> Result<(), String> {
        let pending = self
            .pending
            .as_mut()
            .filter(|p| p.id == id && p.path == view.folder)
            .ok_or("Folder request superseded.")?;
        pending.loaded = Some(view);
        Ok(())
    }

    pub fn activate(
        &mut self,
        current: &mut View,
        path: &Path,
        id: u64,
        picks: &[PathBuf],
    ) -> Result<(), String> {
        current.check_destination(path)?;
        if !self
            .pending
            .as_ref()
            .is_some_and(|p| p.id == id && p.path == path)
        {
            return Err("Folder request superseded.".into());
        }
        // Validate the picks before taking the cached view, including on an error path.
        current.selection(picks)?;
        let pending = self.pending.take().unwrap();
        let mut next = pending
            .loaded
            .or_else(|| {
                if self.root.as_ref().is_some_and(|v| v.folder == path) {
                    self.root.take()
                } else {
                    let index = self.recent.iter().position(|(_, v)| v.folder == path)?;
                    self.recent.remove(index).map(|(_, v)| v)
                }
            })
            .ok_or("Folder view unavailable.")?;
        if !next.current_folder_identity() {
            return Err("Folder changed. Choose it again.".into());
        }
        next.keep_picks(current, picks)?;
        let mut old = std::mem::replace(current, next);
        old.park();
        if old.folder == old.root {
            self.root = Some(old);
        } else {
            let units = old.snapshot_units();
            self.recent
                .retain(|(_, v)| v.folder != old.folder && v.folder != path);
            self.recent.push_front((units, old));
            // Always retain the immediately previous view, even when it alone is oversized.
            while self.recent.len() > 1
                && (self.recent.len() > MAX_RECENT
                    || self.recent.iter().map(|(n, _)| n).sum::<usize>() > MAX_UNITS)
            {
                self.recent.pop_back();
            }
        }
        Ok(())
    }
}
