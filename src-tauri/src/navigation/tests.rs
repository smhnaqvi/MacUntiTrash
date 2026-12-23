use super::{Navigation, Preparation};
use crate::engine::{View, Visit};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{SystemTime, UNIX_EPOCH};

static ACTIVE: AtomicBool = AtomicBool::new(false);

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "spaceglance-navigation-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        for index in 0..14 {
            let nested = root.join(format!("folder-{index:02}")).join("nested");
            fs::create_dir_all(&nested).unwrap();
            fs::write(nested.join("file"), b"fixture").unwrap();
        }
        Self(root)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[derive(Default, Debug)]
struct WalkTrace {
    folders: usize,
    entries: usize,
}

fn load_with_trace(root: &Path, path: &Path, cancel: &AtomicBool) -> (View, WalkTrace) {
    let mut trace = WalkTrace::default();
    let view = View::browse_with_progress(root, path, cancel, &mut |visit| match visit {
        Visit::Folder(_) => trace.folders += 1,
        Visit::Entry(_) => trace.entries += 1,
        _ => (),
    })
    .unwrap();
    (view, trace)
}

fn visit_cached_or_new(nav: &mut Navigation, current: &mut View, path: &Path, id: u64) -> WalkTrace {
    let trace = match nav.begin(current, path, id, false, None).unwrap() {
        Preparation::Cached => WalkTrace::default(),
        Preparation::Load(cancel) => {
            let (next, trace) = load_with_trace(&current.root, path, &cancel);
            nav.finish_load(id, next).unwrap();
            trace
        }
        Preparation::ReloadRequired => panic!("unexpected eviction"),
    };
    nav.activate(current, path, id, &[], None).unwrap();
    trace
}

#[test]
fn evicted_folder_requires_explicit_reload_and_warm_reentry_does_not_walk() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    let first = root.join("folder-00");
    let last = root.join("folder-13");
    let mut current = View::browse(root, root, &ACTIVE).unwrap();
    let captured_at = current.captured_at.expect("live scan completion");
    let mut nav = Navigation::default();
    let mut id = 0;
    for index in 0..14 {
        let folder = root.join(format!("folder-{index:02}"));
        id += 1;
        let trace = visit_cached_or_new(&mut nav, &mut current, &folder, id);
        assert!(trace.folders > 0 && trace.entries > 0);
        id += 1;
        let trace = visit_cached_or_new(&mut nav, &mut current, root, id);
        assert_eq!((trace.folders, trace.entries), (0, 0));
        assert_eq!(current.captured_at, Some(captured_at));
    }

    id += 1;
    let trace = visit_cached_or_new(&mut nav, &mut current, &last, id);
    assert_eq!((trace.folders, trace.entries), (0, 0));
    id += 1;
    visit_cached_or_new(&mut nav, &mut current, root, id);

    id += 1;
    assert!(matches!(
        nav.begin(&current, &first, id, false, None).unwrap(),
        Preparation::ReloadRequired
    ));
    assert_eq!(&current.folder, root);
    assert!(nav.activate(&mut current, &first, id, &[], None).is_err());

    id += 1;
    let Preparation::Load(cancel) = nav.begin(&current, &first, id, true, None).unwrap() else {
        panic!("expected a cancellable reload");
    };
    nav.cancel_request(id);
    assert!(cancel.load(std::sync::atomic::Ordering::Relaxed));
    id += 1;
    assert!(matches!(
        nav.begin(&current, &first, id, false, None).unwrap(),
        Preparation::ReloadRequired
    ));

    id += 1;
    let Preparation::Load(cancel) = nav.begin(&current, &first, id, true, None).unwrap() else {
        panic!("explicit reload must permit a walk");
    };
    let (next, trace) = load_with_trace(root, &first, &cancel);
    assert!(trace.folders > 0 && trace.entries > 0);
    nav.finish_load(id, next).unwrap();
    nav.activate(&mut current, &first, id, &[], None).unwrap();
    assert_eq!(current.folder, first);
    visit_cached_or_new(&mut nav, &mut current, root, id + 1);
    let trace = visit_cached_or_new(&mut nav, &mut current, &first, id + 2);
    assert_eq!((trace.folders, trace.entries), (0, 0));
}

#[test]
fn reload_cannot_open_a_replacement_folder() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    let folder = root.join("folder-00");
    let current = View::browse(root, root, &ACTIVE).unwrap();
    let mut nav = Navigation::default();
    nav.evicted.insert(folder.clone());
    fs::rename(&folder, root.join("original")).unwrap();
    fs::create_dir(&folder).unwrap();
    assert!(nav.begin(&current, &folder, 1, true, None).is_err());
    assert!(nav.pending.is_none());
}

#[test]
fn nav_review_refresh_requires_reload_for_discarded_descendants() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    let parent = root.join("folder-00");
    let child = parent.join("nested");
    let mut current = View::browse(root, root, &ACTIVE).unwrap();
    let mut nav = Navigation::default();
    visit_cached_or_new(&mut nav, &mut current, &parent, 1);
    visit_cached_or_new(&mut nav, &mut current, &child, 2);
    visit_cached_or_new(&mut nav, &mut current, &parent, 3);
    let mut refreshed = View::browse(root, &parent, &ACTIVE).unwrap();
    assert!(!nav.refresh(&current, &refreshed));
    assert!(matches!(
        nav.begin(&refreshed, &child, 4, false, None).unwrap(),
        Preparation::ReloadRequired
    ));
    assert!(nav.pending.is_none());
    assert!(matches!(
        nav.begin(&refreshed, root, 5, false, None).unwrap(),
        Preparation::Cached
    ));
    nav.activate(&mut refreshed, root, 5, &[], None).unwrap();
    let next = View::browse(root, root, &ACTIVE).unwrap();
    nav.refresh(&refreshed, &next);
    assert!(matches!(
        nav.begin(&next, &parent, 6, false, None).unwrap(),
        Preparation::ReloadRequired
    ));
}

#[test]
fn nav_review_type_jump_requires_reload_for_missing_or_replaced_rows() {
    for replaced in [false, true] {
        let fixture = Fixture::new();
        let root = &fixture.0;
        let parent = root.join("folder-00");
        let folder = parent.join("nested");
        let original = folder.join("file");
        let mut current = View::browse(root, root, &ACTIVE).unwrap();
        let mut nav = Navigation::default();
        let Preparation::Load(cancel) = nav
            .begin(&current, &folder, 1, false, Some(&original))
            .unwrap()
        else {
            panic!("expected first load");
        };
        let next = View::browse(root, &folder, &cancel).unwrap();
        nav.finish_load(1, next).unwrap();
        nav.activate(&mut current, &folder, 1, &[], Some(&original))
            .unwrap();
        let item = if replaced {
            fs::rename(&original, folder.join("old")).unwrap();
            original
        } else {
            folder.join("new")
        };
        fs::write(&item, b"fresh").unwrap();
        assert!(!current.has_current_type_row(&item));
        visit_cached_or_new(&mut nav, &mut current, &parent, 2);
        assert!(matches!(
            nav.begin(&current, &folder, 3, false, Some(&item)).unwrap(),
            Preparation::ReloadRequired
        ));
        assert!(nav.pending.is_none());
        let Preparation::Load(cancel) = nav.begin(&current, &folder, 4, true, Some(&item)).unwrap()
        else {
            panic!("expected explicit reload");
        };
        let next = View::browse(root, &folder, &cancel).unwrap();
        nav.finish_load(4, next).unwrap();
        nav.activate(&mut current, &folder, 4, &[], Some(&item))
            .unwrap();
        assert!(current.has_current_type_row(&item));
    }
}

#[test]
fn type_jump_refuses_a_loaded_view_without_the_requested_row() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    let folder = root.join("folder-00/nested");
    let item = folder.join("new");
    let stale = View::browse(root, &folder, &ACTIVE).unwrap();
    fs::write(&item, b"fresh").unwrap();
    let mut current = View::browse(root, root, &ACTIVE).unwrap();
    let mut nav = Navigation::default();
    assert!(matches!(
        nav.begin(&current, &folder, 1, false, Some(&item)).unwrap(),
        Preparation::Load(_)
    ));
    nav.finish_load(1, stale).unwrap();
    assert!(nav
        .activate(&mut current, &folder, 1, &[], Some(&item))
        .is_err());
    assert_eq!(&current.folder, root);
}

#[test]
fn type_jump_rechecks_the_item_before_activating_a_cached_folder() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    let folder = root.join("folder-00/nested");
    let item = folder.join("file");
    let mut current = View::browse(root, root, &ACTIVE).unwrap();
    let mut nav = Navigation::default();
    assert!(nav.begin(&current, &folder, 1, false, None).is_err());
    let Preparation::Load(cancel) = nav.begin(&current, &folder, 2, false, Some(&item)).unwrap()
    else {
        panic!("expected first load");
    };
    let next = View::browse(root, &folder, &cancel).unwrap();
    nav.finish_load(2, next).unwrap();
    nav.activate(&mut current, &folder, 2, &[], Some(&item))
        .unwrap();
    visit_cached_or_new(&mut nav, &mut current, root, 3);
    assert!(matches!(
        nav.begin(&current, &folder, 4, false, Some(&item)).unwrap(),
        Preparation::Cached
    ));
    fs::rename(&item, folder.join("original")).unwrap();
    fs::write(&item, b"replacement").unwrap();
    assert!(nav
        .activate(&mut current, &folder, 4, &[], Some(&item))
        .is_err());
    assert_eq!(&current.folder, root);
}

#[test]
#[ignore = "creates 40,001 empty synthetic files to exercise the real cache budget"]
fn actual_snapshot_budget_eviction_requires_reload() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    let first = root.join("folder-00");
    let large = root.join("large");
    fs::create_dir(&large).unwrap();
    let file_count = super::MAX_UNITS + 1;
    for index in 0..file_count {
        fs::write(large.join(format!("{index:05}")), []).unwrap();
    }

    let (mut current, initial) = load_with_trace(root, root, &ACTIVE);
    let mut nav = Navigation::default();
    let first_walk = visit_cached_or_new(&mut nav, &mut current, &first, 1);
    let root_return = visit_cached_or_new(&mut nav, &mut current, root, 2);
    let large_walk = visit_cached_or_new(&mut nav, &mut current, &large, 3);
    assert_eq!(large_walk.entries, file_count);
    assert!(current.snapshot_units() > super::MAX_UNITS);
    let root_return_after_budget = visit_cached_or_new(&mut nav, &mut current, root, 4);
    assert_eq!(nav.recent.len(), 1);
    assert_eq!(nav.recent[0].1.folder, large);
    assert!(matches!(
        nav.begin(&current, &first, 5, false, None).unwrap(),
        Preparation::ReloadRequired
    ));
    assert!(nav.pending.is_none());
    assert_eq!(&current.folder, root);
    for step in [&root_return, &root_return_after_budget] {
        assert_eq!((step.folders, step.entries), (0, 0));
    }
    let warm_large = visit_cached_or_new(&mut nav, &mut current, &large, 6);
    assert_eq!((warm_large.folders, warm_large.entries), (0, 0));
    println!(
        "cache_budget={}; initial={initial:?}; cold_small={first_walk:?}; cold_large={large_walk:?}; root_returns=0_walks; evicted_reentry=reload_required; warm_large={warm_large:?}",
        super::MAX_UNITS
    );
}
