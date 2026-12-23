use super::*;
const PAGE: usize = 100;

#[derive(Default, serde::Deserialize)]
#[serde(default)]
pub struct PageRequest {
    page: usize,
    ascending: bool,
    focus: Option<PathBuf>,
    revealed: Option<PathBuf>,
    others: bool,
}

fn row(path: &Path, e: &Entry) -> Value {
    let (kind, reason) = e.kind.copy();
    json!({"path":path,"name":path.file_name().and_then(|s|s.to_str()),"bytes":e.size.bytes,"category":kind,"reason":reason,
        "browse":matches!(e.kind,Kind::Folder|Kind::Build),"selectable":e.selectable,"partial":e.size.skipped,"skippedLinks":e.size.links,
        "sensitive":matches!(e.kind,Kind::Data|Kind::Container|Kind::File|Kind::Preferences)})
}

impl View {
    pub fn listing(&self, request: &PageRequest) -> Value {
        let mut items: Vec<_> = self.entries.iter().collect();
        items.sort_by_key(|(_, e)| std::cmp::Reverse(e.size.bytes));
        if self.root != Path::new("/") || self.folder == self.root || items.len() <= PAGE {
            return json!({"rows":items.into_iter().map(|(p,e)|row(p,e)).collect::<Vec<_>>()});
        }
        let total: u64 = items.iter().map(|(_, e)| e.size.bytes).sum();
        let count = items.len();
        let positive = items.partition_point(|(_, e)| e.size.bytes > 0);
        // Keep exactly 0.1% visible. Compare before paging, without rounding
        // or overflowing a u64 for large allocations.
        let visible = items[..positive]
            .partition_point(|(_, e)| u128::from(e.size.bytes) * 1000 >= u128::from(total));
        let leading: Vec<_> = items
            .iter()
            .take(visible.min(6))
            .map(|(p, e)| row(p, e))
            .collect();
        let folders = items.iter().any(|(_, e)| e.kind == Kind::Folder);
        if request.others {
            items.truncate(positive);
            items.drain(..leading.len());
        } else {
            // A small focus target replaces the previous reveal. A regular
            // focus or a page change must keep the same offsets in the list.
            if visible < positive {
                let revealed = request.focus.as_ref()
                    .filter(|path| self.entries.get(*path).is_some_and(|e| {
                        e.size.bytes > 0 && u128::from(e.size.bytes) * 1000 < u128::from(total)
                    }))
                    .or(request.revealed.as_ref());
                items.retain(|(path, e)| {
                    e.size.bytes == 0 || u128::from(e.size.bytes) * 1000 >= u128::from(total)
                        || revealed == Some(*path)
                });
            }
            if request.ascending {
                items.sort_by_key(|(_, e)| e.size.bytes);
            }
        }
        let page = request
            .focus
            .as_ref()
            .and_then(|focus| items.iter().position(|(p, _)| *p == focus))
            .map(|index| index / PAGE)
            .unwrap_or(request.page)
            .min(items.len().saturating_sub(1) / PAGE);
        let rows: Vec<_> = items
            .iter()
            .skip(page * PAGE)
            .take(PAGE)
            .map(|(p, e)| row(p, e))
            .collect();
        let omitted: Vec<_> = self.omitted.iter()
            .filter(|p| !self.entries.contains_key(*p))
            .collect();
        json!({"rows":rows,"paging":{"omitted":omitted,"page":page,"count":count,"visibleCount":items.len(),"total":total,"positive":positive,"leading":leading,"folders":folders}})
    }
}
