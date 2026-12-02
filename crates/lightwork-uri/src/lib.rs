use std::borrow::Borrow;
use std::fmt;
use std::ops::Deref;
use std::str::FromStr;

pub const CANONICAL_ORIGIN: &str = "https://lightwork.run";
pub const CANONICAL_PREFIX: &str = "https://lightwork.run/r/";
pub const ALIAS_SCHEME: &str = "lightwork://";
pub const MAX_RESOURCE_ID_LEN: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[cfg_attr(feature = "serde", serde(rename_all = "snake_case"))]
pub enum AppKind {
    Dematrixed,
    Morral,
    Guston,
}

impl AppKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Dematrixed => "dematrixed",
            Self::Morral => "morral",
            Self::Guston => "guston",
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Dematrixed => "Dematrixed",
            Self::Morral => "Morral",
            Self::Guston => "Guston Studio",
        }
    }
}

impl fmt::Display for AppKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for AppKind {
    type Err = UriError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "dematrixed" => Ok(Self::Dematrixed),
            "morral" => Ok(Self::Morral),
            "guston" => Ok(Self::Guston),
            _ => Err(UriError::UnknownApp),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UriError {
    Empty,
    ForbiddenCharacter,
    QueryNotAllowed,
    UnsupportedOrigin,
    PathTraversal,
    UnknownApp,
    InvalidPath,
    InvalidResourceId,
    UnexpectedFragment,
    InvalidFragment,
}

impl fmt::Display for UriError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let msg = match self {
            Self::Empty => "URI must not be empty",
            Self::ForbiddenCharacter => "URI contains forbidden characters",
            Self::QueryNotAllowed => "query parameters are not allowed in Lightwork URIs",
            Self::UnsupportedOrigin => {
                "URI must start with https://lightwork.run/r/ or lightwork://"
            }
            Self::PathTraversal => "path traversal or encoded path separators are not allowed",
            Self::UnknownApp => "unknown Lightwork app",
            Self::InvalidPath => "invalid Lightwork resource path",
            Self::InvalidResourceId => {
                "resource ID must be 1..=128 ASCII letters, digits, '-' or '_'"
            }
            Self::UnexpectedFragment => "fragment is not allowed for this Lightwork resource",
            Self::InvalidFragment => "invalid fragment format for this Lightwork resource",
        };
        f.write_str(msg)
    }
}

impl std::error::Error for UriError {}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ResourceId(String);

impl ResourceId {
    pub fn new(value: impl Into<String>) -> Result<Self, UriError> {
        let s = value.into();
        if s.is_empty() || s.len() > MAX_RESOURCE_ID_LEN {
            return Err(UriError::InvalidResourceId);
        }
        if !s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(UriError::InvalidResourceId);
        }
        Ok(Self(s))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn into_inner(self) -> String {
        self.0
    }
}

impl Deref for ResourceId {
    type Target = str;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl AsRef<str> for ResourceId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl Borrow<str> for ResourceId {
    fn borrow(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for ResourceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl FromStr for ResourceId {
    type Err = UriError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::new(s)
    }
}

#[cfg(feature = "serde")]
impl serde::Serialize for ResourceId {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

#[cfg(feature = "serde")]
impl<'de> serde::Deserialize<'de> for ResourceId {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Self::new(raw).map_err(serde::de::Error::custom)
    }
}

/// Non-negative media playback offset in milliseconds, formatted canonically as
/// `MM:SS[.frac]` or `HH:MM:SS[.frac]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct MediaTimestamp {
    millis: u64,
}

impl MediaTimestamp {
    /// Maximum supported timestamp: 999:59:59.999.
    pub const MAX_MILLIS: u64 = 999 * 3_600_000 + 59 * 60_000 + 59 * 1_000 + 999;

    pub fn from_millis(millis: u64) -> Result<Self, UriError> {
        if millis > Self::MAX_MILLIS {
            return Err(UriError::InvalidFragment);
        }
        Ok(Self { millis })
    }

    pub const fn as_millis(self) -> u64 {
        self.millis
    }
}

impl FromStr for MediaTimestamp {
    type Err = UriError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        if s.is_empty() {
            return Err(UriError::InvalidFragment);
        }
        let (whole_part, frac_ms) = match s.split_once('.') {
            Some((w, f)) => {
                if f.is_empty() || f.len() > 3 || !f.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(UriError::InvalidFragment);
                }
                let val: u64 = f.parse().map_err(|_| UriError::InvalidFragment)?;
                let scaled = match f.len() {
                    1 => val * 100,
                    2 => val * 10,
                    3 => val,
                    _ => return Err(UriError::InvalidFragment),
                };
                (w, scaled)
            }
            None => (s, 0),
        };

        let parts: Vec<&str> = whole_part.split(':').collect();
        if parts.is_empty() || parts.len() > 3 {
            return Err(UriError::InvalidFragment);
        }
        for part in &parts {
            if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
                return Err(UriError::InvalidFragment);
            }
        }

        let total_secs: u64 = match parts.as_slice() {
            [secs] => secs.parse().map_err(|_| UriError::InvalidFragment)?,
            [mins, secs] => {
                let m: u64 = mins.parse().map_err(|_| UriError::InvalidFragment)?;
                let sc: u64 = secs.parse().map_err(|_| UriError::InvalidFragment)?;
                if sc >= 60 {
                    return Err(UriError::InvalidFragment);
                }
                m.checked_mul(60)
                    .and_then(|v| v.checked_add(sc))
                    .ok_or(UriError::InvalidFragment)?
            }
            [hours, mins, secs] => {
                let h: u64 = hours.parse().map_err(|_| UriError::InvalidFragment)?;
                let m: u64 = mins.parse().map_err(|_| UriError::InvalidFragment)?;
                let sc: u64 = secs.parse().map_err(|_| UriError::InvalidFragment)?;
                if m >= 60 || sc >= 60 {
                    return Err(UriError::InvalidFragment);
                }
                h.checked_mul(3600)
                    .and_then(|v| v.checked_add(m * 60))
                    .and_then(|v| v.checked_add(sc))
                    .ok_or(UriError::InvalidFragment)?
            }
            _ => return Err(UriError::InvalidFragment),
        };

        let millis = total_secs
            .checked_mul(1000)
            .and_then(|v| v.checked_add(frac_ms))
            .ok_or(UriError::InvalidFragment)?;
        Self::from_millis(millis)
    }
}

impl fmt::Display for MediaTimestamp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let total_secs = self.millis / 1000;
        let ms = self.millis % 1000;
        let hours = total_secs / 3600;
        let mins = (total_secs % 3600) / 60;
        let secs = total_secs % 60;
        if hours > 0 {
            write!(f, "{hours:02}:{mins:02}:{secs:02}")?;
        } else {
            write!(f, "{mins:02}:{secs:02}")?;
        }
        if ms > 0 {
            if ms.is_multiple_of(100) {
                write!(f, ".{}", ms / 100)?;
            } else if ms.is_multiple_of(10) {
                write!(f, ".{:02}", ms / 10)?;
            } else {
                write!(f, ".{ms:03}")?;
            }
        }
        Ok(())
    }
}

#[cfg(feature = "serde")]
impl serde::Serialize for MediaTimestamp {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[cfg(feature = "serde")]
impl<'de> serde::Deserialize<'de> for MediaTimestamp {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        raw.parse().map_err(serde::de::Error::custom)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum LightworkResource {
    DematrixedNode {
        workspace_id: ResourceId,
        node_id: ResourceId,
    },
    DematrixedView {
        workspace_id: ResourceId,
        view_id: ResourceId,
    },
    DematrixedReview {
        workspace_id: ResourceId,
        review_id: ResourceId,
    },
    MorralPocket {
        bag_id: ResourceId,
        pocket_id: ResourceId,
    },
    MorralThing {
        bag_id: ResourceId,
        thing_id: ResourceId,
        timestamp: Option<MediaTimestamp>,
    },
    MorralReview {
        bag_id: ResourceId,
        review_id: ResourceId,
        moment: Option<u32>,
    },
    GustonPainting {
        studio_id: ResourceId,
        painting_id: ResourceId,
    },
    GustonSketchbookPage {
        studio_id: ResourceId,
        sketchbook_id: ResourceId,
        page_id: ResourceId,
    },
    GustonGraphTake {
        studio_id: ResourceId,
        graph_id: ResourceId,
        take_id: ResourceId,
    },
}

impl LightworkResource {
    pub const fn app(&self) -> AppKind {
        match self {
            Self::DematrixedNode { .. }
            | Self::DematrixedView { .. }
            | Self::DematrixedReview { .. } => AppKind::Dematrixed,
            Self::MorralPocket { .. } | Self::MorralThing { .. } | Self::MorralReview { .. } => {
                AppKind::Morral
            }
            Self::GustonPainting { .. }
            | Self::GustonSketchbookPage { .. }
            | Self::GustonGraphTake { .. } => AppKind::Guston,
        }
    }

    pub const fn kind(&self) -> &'static str {
        match self {
            Self::DematrixedNode { .. } => "node",
            Self::DematrixedView { .. } => "view",
            Self::DematrixedReview { .. } => "review",
            Self::MorralPocket { .. } => "pocket",
            Self::MorralThing { .. } => "thing",
            Self::MorralReview { .. } => "review",
            Self::GustonPainting { .. } => "painting",
            Self::GustonSketchbookPage { .. } => "sketchbook_page",
            Self::GustonGraphTake { .. } => "graph_take",
        }
    }

    fn write_relative(&self, out: &mut String) {
        use std::fmt::Write;
        match self {
            Self::DematrixedNode {
                workspace_id,
                node_id,
            } => {
                let _ = write!(out, "dematrixed/ws/{workspace_id}/node/{node_id}");
            }
            Self::DematrixedView {
                workspace_id,
                view_id,
            } => {
                let _ = write!(out, "dematrixed/ws/{workspace_id}/view/{view_id}");
            }
            Self::DematrixedReview {
                workspace_id,
                review_id,
            } => {
                let _ = write!(out, "dematrixed/ws/{workspace_id}/review/{review_id}");
            }
            Self::MorralPocket { bag_id, pocket_id } => {
                let _ = write!(out, "morral/bag/{bag_id}/pocket/{pocket_id}");
            }
            Self::MorralThing {
                bag_id,
                thing_id,
                timestamp,
            } => {
                let _ = write!(out, "morral/bag/{bag_id}/thing/{thing_id}");
                if let Some(ts) = timestamp {
                    let _ = write!(out, "#t={ts}");
                }
            }
            Self::MorralReview {
                bag_id,
                review_id,
                moment,
            } => {
                let _ = write!(out, "morral/bag/{bag_id}/review/{review_id}");
                if let Some(m) = moment {
                    let _ = write!(out, "#m={m}");
                }
            }
            Self::GustonPainting {
                studio_id,
                painting_id,
            } => {
                let _ = write!(out, "guston/studio/{studio_id}/painting/{painting_id}");
            }
            Self::GustonSketchbookPage {
                studio_id,
                sketchbook_id,
                page_id,
            } => {
                let _ = write!(
                    out,
                    "guston/studio/{studio_id}/sketchbook/{sketchbook_id}/page/{page_id}"
                );
            }
            Self::GustonGraphTake {
                studio_id,
                graph_id,
                take_id,
            } => {
                let _ = write!(
                    out,
                    "guston/studio/{studio_id}/graph/{graph_id}/take/{take_id}"
                );
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct LightworkUri {
    resource: LightworkResource,
}

impl LightworkUri {
    pub const fn new(resource: LightworkResource) -> Self {
        Self { resource }
    }

    pub fn parse(input: &str) -> Result<Self, UriError> {
        if input.is_empty() {
            return Err(UriError::Empty);
        }
        if input.bytes().any(|b| b <= 0x20 || b == 0x7f || b == b'\\') {
            return Err(UriError::ForbiddenCharacter);
        }
        if input.contains('?') {
            return Err(UriError::QueryNotAllowed);
        }

        let (without_fragment, fragment) = match input.split_once('#') {
            Some((head, frag)) => {
                if frag.is_empty() || frag.contains('#') {
                    return Err(UriError::InvalidFragment);
                }
                (head, Some(frag))
            }
            None => (input, None),
        };

        let relative = if let Some(rest) = without_fragment.strip_prefix(CANONICAL_PREFIX) {
            rest
        } else if let Some(rest) = without_fragment.strip_prefix("lightwork://r/") {
            rest
        } else if let Some(rest) = without_fragment.strip_prefix(ALIAS_SCHEME) {
            rest
        } else {
            return Err(UriError::UnsupportedOrigin);
        };

        Self::parse_relative(relative, fragment)
    }

    /// Parse a `/r/<app>/...` path (without origin) as received by HTTP servers.
    pub fn parse_path(path: &str) -> Result<Self, UriError> {
        if path.is_empty() {
            return Err(UriError::Empty);
        }
        if path.bytes().any(|b| b <= 0x20 || b == 0x7f || b == b'\\') {
            return Err(UriError::ForbiddenCharacter);
        }
        if path.contains('?') {
            return Err(UriError::QueryNotAllowed);
        }
        if path.contains('#') {
            return Err(UriError::UnexpectedFragment);
        }
        let Some(relative) = path.strip_prefix("/r/") else {
            return Err(UriError::InvalidPath);
        };
        Self::parse_relative(relative, None)
    }

    fn parse_relative(relative: &str, fragment: Option<&str>) -> Result<Self, UriError> {
        if relative.is_empty()
            || relative.starts_with('/')
            || relative.ends_with('/')
            || relative.contains("//")
        {
            return Err(UriError::InvalidPath);
        }
        if relative.contains('%') {
            return Err(UriError::PathTraversal);
        }

        let segments: Vec<&str> = relative.split('/').collect();
        for seg in &segments {
            if *seg == "." || *seg == ".." {
                return Err(UriError::PathTraversal);
            }
        }

        let app = AppKind::from_str(segments[0])?;
        let resource = match (app, segments.as_slice()) {
            (AppKind::Dematrixed, ["dematrixed", "ws", ws, "node", node]) => {
                reject_fragment(fragment)?;
                LightworkResource::DematrixedNode {
                    workspace_id: ResourceId::new(*ws)?,
                    node_id: ResourceId::new(*node)?,
                }
            }
            (AppKind::Dematrixed, ["dematrixed", "ws", ws, "view", view]) => {
                reject_fragment(fragment)?;
                LightworkResource::DematrixedView {
                    workspace_id: ResourceId::new(*ws)?,
                    view_id: ResourceId::new(*view)?,
                }
            }
            (AppKind::Dematrixed, ["dematrixed", "ws", ws, "review", review]) => {
                reject_fragment(fragment)?;
                LightworkResource::DematrixedReview {
                    workspace_id: ResourceId::new(*ws)?,
                    review_id: ResourceId::new(*review)?,
                }
            }
            (AppKind::Morral, ["morral", "bag", bag, "pocket", pocket]) => {
                reject_fragment(fragment)?;
                LightworkResource::MorralPocket {
                    bag_id: ResourceId::new(*bag)?,
                    pocket_id: ResourceId::new(*pocket)?,
                }
            }
            (AppKind::Morral, ["morral", "bag", bag, "thing", thing]) => {
                let timestamp = match fragment {
                    None => None,
                    Some(frag) => {
                        let raw_ts = frag.strip_prefix("t=").ok_or(UriError::InvalidFragment)?;
                        Some(raw_ts.parse::<MediaTimestamp>()?)
                    }
                };
                LightworkResource::MorralThing {
                    bag_id: ResourceId::new(*bag)?,
                    thing_id: ResourceId::new(*thing)?,
                    timestamp,
                }
            }
            (AppKind::Morral, ["morral", "bag", bag, "review", review]) => {
                let moment = match fragment {
                    None => None,
                    Some(frag) => {
                        let raw_m = frag.strip_prefix("m=").ok_or(UriError::InvalidFragment)?;
                        Some(parse_strict_u32(raw_m)?)
                    }
                };
                LightworkResource::MorralReview {
                    bag_id: ResourceId::new(*bag)?,
                    review_id: ResourceId::new(*review)?,
                    moment,
                }
            }
            (AppKind::Guston, ["guston", "studio", studio, "painting", painting]) => {
                reject_fragment(fragment)?;
                LightworkResource::GustonPainting {
                    studio_id: ResourceId::new(*studio)?,
                    painting_id: ResourceId::new(*painting)?,
                }
            }
            (AppKind::Guston, ["guston", "studio", studio, "sketchbook", book, "page", page]) => {
                reject_fragment(fragment)?;
                LightworkResource::GustonSketchbookPage {
                    studio_id: ResourceId::new(*studio)?,
                    sketchbook_id: ResourceId::new(*book)?,
                    page_id: ResourceId::new(*page)?,
                }
            }
            (AppKind::Guston, ["guston", "studio", studio, "graph", graph, "take", take]) => {
                reject_fragment(fragment)?;
                LightworkResource::GustonGraphTake {
                    studio_id: ResourceId::new(*studio)?,
                    graph_id: ResourceId::new(*graph)?,
                    take_id: ResourceId::new(*take)?,
                }
            }
            _ => return Err(UriError::InvalidPath),
        };

        Ok(Self { resource })
    }

    pub const fn app(&self) -> AppKind {
        self.resource.app()
    }

    pub const fn resource_kind(&self) -> &'static str {
        self.resource.kind()
    }

    pub const fn resource(&self) -> &LightworkResource {
        &self.resource
    }

    pub fn canonical_url(&self) -> String {
        let mut out = String::with_capacity(96);
        out.push_str(CANONICAL_PREFIX);
        self.resource.write_relative(&mut out);
        out
    }

    pub fn alias_url(&self) -> String {
        let mut out = String::with_capacity(80);
        out.push_str(ALIAS_SCHEME);
        self.resource.write_relative(&mut out);
        out
    }

    pub fn canonical_path(&self) -> String {
        let mut rel = String::with_capacity(72);
        self.resource.write_relative(&mut rel);
        let path_only = rel.split('#').next().unwrap_or(&rel);
        format!("/r/{path_only}")
    }

    pub fn dematrixed_node(
        workspace_id: impl Into<String>,
        node_id: impl Into<String>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::DematrixedNode {
            workspace_id: ResourceId::new(workspace_id)?,
            node_id: ResourceId::new(node_id)?,
        }))
    }

    pub fn dematrixed_view(
        workspace_id: impl Into<String>,
        view_id: impl Into<String>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::DematrixedView {
            workspace_id: ResourceId::new(workspace_id)?,
            view_id: ResourceId::new(view_id)?,
        }))
    }

    pub fn dematrixed_review(
        workspace_id: impl Into<String>,
        review_id: impl Into<String>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::DematrixedReview {
            workspace_id: ResourceId::new(workspace_id)?,
            review_id: ResourceId::new(review_id)?,
        }))
    }

    pub fn morral_pocket(
        bag_id: impl Into<String>,
        pocket_id: impl Into<String>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::MorralPocket {
            bag_id: ResourceId::new(bag_id)?,
            pocket_id: ResourceId::new(pocket_id)?,
        }))
    }

    pub fn morral_thing(
        bag_id: impl Into<String>,
        thing_id: impl Into<String>,
        timestamp: Option<MediaTimestamp>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::MorralThing {
            bag_id: ResourceId::new(bag_id)?,
            thing_id: ResourceId::new(thing_id)?,
            timestamp,
        }))
    }

    pub fn morral_review(
        bag_id: impl Into<String>,
        review_id: impl Into<String>,
        moment: Option<u32>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::MorralReview {
            bag_id: ResourceId::new(bag_id)?,
            review_id: ResourceId::new(review_id)?,
            moment,
        }))
    }

    pub fn guston_painting(
        studio_id: impl Into<String>,
        painting_id: impl Into<String>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::GustonPainting {
            studio_id: ResourceId::new(studio_id)?,
            painting_id: ResourceId::new(painting_id)?,
        }))
    }

    pub fn guston_sketchbook_page(
        studio_id: impl Into<String>,
        sketchbook_id: impl Into<String>,
        page_id: impl Into<String>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::GustonSketchbookPage {
            studio_id: ResourceId::new(studio_id)?,
            sketchbook_id: ResourceId::new(sketchbook_id)?,
            page_id: ResourceId::new(page_id)?,
        }))
    }

    pub fn guston_graph_take(
        studio_id: impl Into<String>,
        graph_id: impl Into<String>,
        take_id: impl Into<String>,
    ) -> Result<Self, UriError> {
        Ok(Self::new(LightworkResource::GustonGraphTake {
            studio_id: ResourceId::new(studio_id)?,
            graph_id: ResourceId::new(graph_id)?,
            take_id: ResourceId::new(take_id)?,
        }))
    }
}

fn reject_fragment(fragment: Option<&str>) -> Result<(), UriError> {
    if fragment.is_some() {
        return Err(UriError::UnexpectedFragment);
    }
    Ok(())
}

fn parse_strict_u32(raw: &str) -> Result<u32, UriError> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return Err(UriError::InvalidFragment);
    }
    if raw.len() > 1 && raw.starts_with('0') {
        return Err(UriError::InvalidFragment);
    }
    raw.parse().map_err(|_| UriError::InvalidFragment)
}

impl fmt::Display for LightworkUri {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.canonical_url())
    }
}

impl FromStr for LightworkUri {
    type Err = UriError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

#[cfg(feature = "serde")]
impl serde::Serialize for LightworkUri {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.canonical_url())
    }
}

#[cfg(feature = "serde")]
impl<'de> serde::Deserialize<'de> for LightworkUri {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Self::parse(&raw).map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_all_canonical_universal_links() {
        let cases = [
            "https://lightwork.run/r/dematrixed/ws/ws-1/node/550e8400-e29b-41d4-a716-446655440000",
            "https://lightwork.run/r/dematrixed/ws/ws_1/view/v_2",
            "https://lightwork.run/r/dematrixed/ws/ws-1/review/rev-9",
            "https://lightwork.run/r/morral/bag/bag_01/pocket/p_99",
            "https://lightwork.run/r/morral/bag/bag_01/thing/th_7",
            "https://lightwork.run/r/morral/bag/bag_01/thing/th_7#t=00:14.2",
            "https://lightwork.run/r/morral/bag/bag_01/thing/th_7#t=01:02:03.05",
            "https://lightwork.run/r/morral/bag/bag_01/review/rev_4",
            "https://lightwork.run/r/morral/bag/bag_01/review/rev_4#m=3",
            "https://lightwork.run/r/guston/studio/st-1/painting/pt-2",
            "https://lightwork.run/r/guston/studio/st-1/sketchbook/bk-3/page/pg-4",
            "https://lightwork.run/r/guston/studio/st-1/graph/gr-5/take/tk-6",
        ];

        for raw in cases {
            let parsed = LightworkUri::parse(raw).unwrap_or_else(|e| panic!("{raw}: {e}"));
            assert_eq!(parsed.canonical_url(), raw);
            assert_eq!(parsed.to_string(), raw);
        }
    }

    #[test]
    fn normalizes_lightwork_scheme_aliases() {
        let u1 = LightworkUri::parse("lightwork://dematrixed/ws/w1/node/n1").unwrap();
        assert_eq!(
            u1.canonical_url(),
            "https://lightwork.run/r/dematrixed/ws/w1/node/n1"
        );
        assert_eq!(u1.alias_url(), "lightwork://dematrixed/ws/w1/node/n1");
        assert_eq!(u1.app(), AppKind::Dematrixed);

        let u2 = LightworkUri::parse("lightwork://r/morral/bag/b1/thing/t1#t=14.2").unwrap();
        assert_eq!(
            u2.canonical_url(),
            "https://lightwork.run/r/morral/bag/b1/thing/t1#t=00:14.2"
        );
        assert_eq!(u2.app(), AppKind::Morral);

        let u3 = LightworkUri::parse("lightwork://guston/studio/s1/graph/g1/take/k1").unwrap();
        assert_eq!(
            u3.canonical_url(),
            "https://lightwork.run/r/guston/studio/s1/graph/g1/take/k1"
        );
        assert_eq!(u3.app(), AppKind::Guston);
    }

    #[test]
    fn rejects_malformed_and_smuggled_uris() {
        let invalid = [
            "",
            "http://lightwork.run/r/dematrixed/ws/w1/node/n1",
            "https://evil.example/r/dematrixed/ws/w1/node/n1",
            "https://lightwork.run/r/unknown/ws/w1/node/n1",
            "https://lightwork.run/r/dematrixed/ws/../node/n1",
            "https://lightwork.run/r/dematrixed/ws/./node/n1",
            "https://lightwork.run/r/dematrixed/ws/%2e%2e/node/n1",
            "https://lightwork.run/r/dematrixed/ws/w1/node/n1?foo=bar",
            "https://lightwork.run/r/dematrixed/ws/w1/node/n1#frag",
            "https://lightwork.run/r/morral/bag/b1/pocket/p1#t=00:01",
            "https://lightwork.run/r/morral/bag/b1/thing/t1#m=3",
            "https://lightwork.run/r/morral/bag/b1/thing/t1#t=00:60",
            "https://lightwork.run/r/morral/bag/b1/thing/t1#t=00:14.2&x=1",
            "https://lightwork.run/r/morral/bag/b1/review/r1#m=03",
            "https://lightwork.run/r/morral/bag/b1/review/r1#m=-1",
            "https://lightwork.run/r/morral/bag/b1/review/r1#t=00:01",
            "https://lightwork.run/r/guston/studio/s1/painting/p1/",
            "https://lightwork.run/r/guston/studio/s1//painting/p1",
            "https://lightwork.run/r/guston/studio/s1/painting/p1\\x",
            "https://lightwork.run/r/guston/studio/s1/painting/bad.id",
            "https://lightwork.run/r/guston/studio/s1/painting/p1#hash",
            "https://lightwork.run/r/dematrixed/ws/w1/node/n1 ",
        ];

        for raw in invalid {
            assert!(
                LightworkUri::parse(raw).is_err(),
                "expected URI to be rejected: {raw:?}"
            );
        }

        let too_long = format!(
            "https://lightwork.run/r/guston/studio/s1/painting/{}",
            "a".repeat(MAX_RESOURCE_ID_LEN + 1)
        );
        assert_eq!(
            LightworkUri::parse(&too_long),
            Err(UriError::InvalidResourceId)
        );
    }

    #[test]
    fn parses_server_paths_without_origin() {
        let uri = LightworkUri::parse_path("/r/guston/studio/s1/sketchbook/b1/page/p1").unwrap();
        assert_eq!(
            uri.canonical_path(),
            "/r/guston/studio/s1/sketchbook/b1/page/p1"
        );
        assert!(LightworkUri::parse_path("/r/morral/bag/b1/thing/t1#t=00:01").is_err());
        assert!(LightworkUri::parse_path("/r/morral/bag/b1/thing/t1?x=1").is_err());
    }
}
