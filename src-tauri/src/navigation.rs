use crate::engine::{Catalog, View};
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

const MAX_RECENT: usize = 12;
// Count entries and their hard-link/omission records. The root is pinned separately.
const MAX_UNITS: usize = 40_000;
// Once full, require confirmation for every miss until the next scan scope.
const MAX_EVICTED: usize = 4096;

pub enum Preparation {
    Cached,
    Load(Arc<AtomicBool>),
    ReloadRequired,
}

fn check_destination(current: &View, path: &Path, type_item: Option<&Path>) -> Result<(), String> {
    match type_item {
        Some(item) => current.check_type_destination(path, item),
        None => current.check_destination(path),
    }
}

fn remember_eviction(evicted: &mut HashSet<PathBuf>, folder: &Path) {
    if evicted.len() < MAX_EVICTED {
        evicted.insert(folder.to_owned());
    }
}

struct Pending {
    id: u64,
    path: PathBuf,
    type_item: Option<PathBuf>,
    cancel: Arc<AtomicBool>,
    loaded: Option<View>,
    reload: bool,
}

#[derive(Default)]
pub struct Navigation {
    root: Option<View>,
    // A refreshed subtree supersedes the original index, even if indexing failed.
    refreshed: Vec<(PathBuf, Option<Catalog>)>,
    recent: VecDeque<(usize, View)>,
    evicted: HashSet<PathBuf>,
    pending: Option<Pending>,
    latest: u64,
}

impl Navigation {
    pub fn invalidate(&mut self) {
        self.cancel();
        self.latest = 0;
        self.recent.clear();
        self.evicted.clear();
        self.root = None;
        self.refreshed.clear();
    }

    fn replace_catalog(&mut self, next: &View) {
        if next.root != Path::new("/") { return; }
        self.refreshed.retain(|(p, _)| !p.starts_with(&next.folder));
        if next.folder != next.root {
            self.refreshed.push((next.folder.clone(), next.catalog.clone()));
            if self.refreshed.len() > MAX_RECENT {
                let expired = self.refreshed.len() - MAX_RECENT - 1;
                self.refreshed[expired].1 = None;
            }
        }
    }

    pub fn refresh(&mut self, old: &View, next: &View) -> bool {
        if old.app_id.is_some() {
            self.invalidate();
            return true;
        }
        let unchanged = old.same_listing(next);
        // Keep the original ancestor aggregates when the scan confirms the
        // existing snapshot. A root scan always starts a new index.
        let expired = self.refreshed.iter().any(|(path, index)| {
            index.is_none() && (old.folder.starts_with(path) || path.starts_with(&old.folder))
        });
        if !unchanged || old.folder == old.root
            || old.catalog.is_none() || (expired && next.catalog.is_some())
        {
            self.replace_catalog(next);
        }
        self.cancel();
        self.recent.retain(|(_, v)| {
            let discard = v.folder.starts_with(&old.folder)
                || (!unchanged && old.folder.starts_with(&v.folder));
            if discard {
                remember_eviction(&mut self.evicted, &v.folder);
            }
            !discard
        });
        // The startup overview represents the completed Scan Mac. Only an explicit
        // root scan replaces it; returning from a child must never walk the disk.
        if old.folder == old.root {
            self.root = None;
        } else if !unchanged && old.root != Path::new("/") {
            if let Some(root) = self.root.take() {
                remember_eviction(&mut self.evicted, &root.folder);
            }
        }
        !unchanged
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
    pub fn catalog(&self, current: &View, path: &Path) -> Option<Catalog> {
        if current.root != Path::new("/") || path == current.root { return None; }
        // A new scan covers descendants only. Neither its own listing nor
        // ancestor aggregates can be recovered from the older snapshot.
        if self.refreshed.iter().any(|(p, _)| p.starts_with(path)) {
            return None;
        }
        if let Some((_, index)) = self.refreshed.iter().rev().find(|(p, _)| path.starts_with(p)) {
            return index.clone();
        }
        self.root.as_ref().unwrap_or(current).catalog.clone()
    }

    pub fn begin(
        &mut self,
        current: &View,
        path: &Path,
        id: u64,
        reload: bool,
        type_item: Option<&Path>,
    ) -> Result<Preparation, String> {
        if id <= self.latest {
            return Err("Folder request superseded.".into());
        }
        self.latest = id;
        self.cancel();
        check_destination(current, path, type_item)?;
        let snapshot = self
            .root
            .iter()
            .chain(self.recent.iter().map(|(_, v)| v))
            .find(|v| v.folder == path);
        let cached = snapshot.is_some_and(|view| {
            view.current_folder_identity()
                && type_item.is_none_or(|item| view.has_current_type_row(item))
        });
        if !cached && path == Path::new("/") {
            return Err("The startup overview is unavailable. Run Scan Mac again.".into());
        }
        let evicted = self.evicted.len() >= MAX_EVICTED || self.evicted.contains(path);
        let missing = if current.root == Path::new("/") {
            self.catalog(current, path).is_none()
        } else {
            evicted
        };
        if !cached && !reload && (snapshot.is_some() || missing) {
            return Ok(Preparation::ReloadRequired);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        self.pending = Some(Pending {
            id,
            path: path.into(),
            type_item: type_item.map(Path::to_owned),
            cancel: cancel.clone(),
            loaded: None,
            reload,
        });
        Ok(if cached {
            Preparation::Cached
        } else {
            Preparation::Load(cancel)
        })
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
        type_item: Option<&Path>,
    ) -> Result<(), String> {
        check_destination(current, path, type_item)?;
        if !self.pending.as_ref().is_some_and(|p| {
            p.id == id && p.path == path && p.type_item.as_deref() == type_item
        }) {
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
        if type_item.is_some_and(|item| !next.has_current_type_row(item)) {
            return Err("Item changed. Scan again to review its folder.".into());
        }
        next.keep_picks(current, picks)?;
        let mut old = std::mem::replace(current, next);
        old.park();
        let refreshed = pending.reload && current.root == Path::new("/");
        let incompatible = refreshed && path.starts_with(&old.folder)
            && !old.matches_child_summary(current);
        if refreshed {
            self.replace_catalog(current);
            self.recent.retain(|(_, v)| {
                !v.folder.starts_with(path)
                    && (!path.starts_with(&v.folder) || (!incompatible && old.folder.starts_with(&v.folder)))
            });
        }
        // An explicit reload can replace a stale snapshot still in recent.
        self.recent
            .retain(|(_, v)| v.folder != old.folder && v.folder != path);
        if old.folder == old.root {
            self.root = Some(old);
        } else if incompatible || (refreshed && old.folder.starts_with(path)
            && (current.catalog.is_some() || !current.matches_child_summary(&old))) {
            // The previous folder is part of the replaced snapshot.
            return Ok(());
        } else {
            let units = old.snapshot_units();
            self.recent.push_front((units, old));
            // Always retain the immediately previous view, even when it alone is oversized.
            while self.recent.len() > 1
                && (self.recent.len() > MAX_RECENT
                    || self.recent.iter().map(|(n, _)| n).sum::<usize>() > MAX_UNITS)
            {
                if let Some((_, view)) = self.recent.pop_back() {
                    remember_eviction(&mut self.evicted, &view.folder);
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
