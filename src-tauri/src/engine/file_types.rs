use super::{key, local, Key};
use serde_json::{json, Value};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap, HashSet};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

const DETAIL_LIMIT: usize = 250;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[derive(serde::Serialize, serde::Deserialize)]
pub(super) enum FileType {
    Videos,
    Images,
    Audio,
    Documents,
    Archives,
    Installers,
    Packages,
    Other,
}

impl FileType {
    fn label(self) -> &'static str {
        match self {
            Self::Videos => "Videos",
            Self::Images => "Images",
            Self::Audio => "Audio",
            Self::Documents => "Documents",
            Self::Archives => "Archives",
            Self::Installers => "Installers",
            Self::Packages => "Packages",
            Self::Other => "Other",
        }
    }

    fn of(path: &Path) -> Self {
        match path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "mp4" | "mov" | "m4v" | "mkv" | "avi" | "webm" | "mpg" | "mpeg" | "mts" | "m2ts"
            | "wmv" => Self::Videos,
            "jpg" | "jpeg" | "png" | "gif" | "heic" | "heif" | "tif" | "tiff" | "webp" | "svg"
            | "raw" | "dng" | "psd" => Self::Images,
            "mp3" | "m4a" | "aac" | "wav" | "flac" | "aiff" | "ogg" | "opus" | "alac" => {
                Self::Audio
            }
            "pdf" | "txt" | "rtf" | "doc" | "docx" | "odt" | "xls" | "xlsx" | "csv" | "ppt"
            | "pptx" | "pages" | "numbers" | "key" | "md" | "epub" => Self::Documents,
            "zip" | "tar" | "gz" | "bz2" | "xz" | "7z" | "rar" | "tgz" | "zst" => Self::Archives,
            "dmg" | "pkg" | "mpkg" => Self::Installers,
            _ => Self::Other,
        }
    }
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct TypeItem {
    bytes: u64,
    path: PathBuf,
    identity: Key,
}

#[derive(Default)]
struct Group {
    bytes: u64,
    count: usize,
    largest: BinaryHeap<Reverse<TypeItem>>,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(super) struct Category {
    label: FileType,
    pub(super) bytes: u64,
    count: usize,
    items: Vec<TypeItem>,
}

#[derive(Default)]
pub(super) struct FileIndex {
    groups: BTreeMap<FileType, Group>,
    hard_links: HashSet<Key>,
}

impl FileIndex {
    pub(super) fn count_file(&mut self, metadata: &fs::Metadata) -> bool {
        metadata.nlink() == 1 || self.hard_links.insert(key(metadata))
    }

    pub(super) fn record_file(&mut self, path: &Path, bytes: u64, identity: Key) {
        self.record(FileType::of(path), path, bytes, identity);
    }

    pub(super) fn record_package(&mut self, path: &Path, bytes: u64, identity: Key) {
        self.record(FileType::Packages, path, bytes, identity);
    }

    fn record(&mut self, label: FileType, path: &Path, bytes: u64, identity: Key) {
        let group = self.groups.entry(label).or_default();
        group.bytes += bytes;
        group.count += 1;
        if path.to_str().is_none() {
            return;
        }
        if group.largest.len() == DETAIL_LIMIT {
            let Some(mut smallest) = group.largest.peek_mut() else {
                return;
            };
            if (bytes, path) <= (smallest.0.bytes, smallest.0.path.as_path()) {
                return;
            }
            *smallest = Reverse(TypeItem {
                bytes,
                path: path.into(),
                identity,
            });
        } else {
            group.largest.push(Reverse(TypeItem {
                bytes,
                path: path.into(),
                identity,
            }));
        }
    }

    pub(super) fn finish(self) -> Vec<Category> {
        let mut categories: Vec<_> = self
            .groups
            .into_iter()
            .map(|(label, group)| Category {
                label,
                bytes: group.bytes,
                count: group.count,
                items: group
                    .largest
                    .into_sorted_vec()
                    .into_iter()
                    .map(|item| item.0)
                    .collect(),
            })
            .collect();
        categories.sort_by_key(|category| Reverse(category.bytes));
        categories
    }
}

impl Category {
    pub(super) fn resolve(&mut self, folder: &Path) {
        for item in &mut self.items { item.path = folder.join(&item.path); }
    }

    pub(super) fn detail_count(&self) -> usize {
        self.items.len()
    }

    pub(super) fn output(&self) -> Value {
        let items: Vec<_> = self
            .items
            .iter()
            .map(|item| json!({"path":item.path,"bytes":item.bytes}))
            .collect();
        json!({"label":self.label.label(),"bytes":self.bytes,"count":self.count,"items":items})
    }

    pub(super) fn contains(&self, path: &Path) -> bool {
        self.items.iter().any(|item| item.path == path)
    }

    pub(super) fn contains_current(&self, path: &Path) -> bool {
        self.items.iter().any(|item| {
            item.path == path && local(path).is_ok_and(|metadata| key(&metadata) == item.identity)
        })
    }
}
