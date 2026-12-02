use std::fmt;

pub use lightwork_uri::{
    AppKind, LightworkResource, LightworkUri, MediaTimestamp, ResourceId, UriError,
};
use serde::{Deserialize, Deserializer, Serialize};

pub const LOCAL_SOCKET_PROTOCOL_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProtoError {
    InvalidMediaPoint,
    CardStateMismatch,
}

impl fmt::Display for ProtoError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidMediaPoint => {
                f.write_str("media point coordinates must be finite values in 0.0..=1.0")
            }
            Self::CardStateMismatch => {
                f.write_str("ResolveUriResponse card must be Some only when state is loaded")
            }
        }
    }
}

impl std::error::Error for ProtoError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardState {
    Loaded,
    Deleted,
    NoAccess,
    Offline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewResolution {
    Open,
    Done,
    WontDo,
}

/// Normalized top-left coordinate in `0.0..=1.0` for anchoring review pins across apps.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct MediaPoint {
    x: f64,
    y: f64,
}

impl MediaPoint {
    pub fn new(x: f64, y: f64) -> Result<Self, ProtoError> {
        if !x.is_finite()
            || !y.is_finite()
            || !(0.0..=1.0).contains(&x)
            || !(0.0..=1.0).contains(&y)
        {
            return Err(ProtoError::InvalidMediaPoint);
        }
        Ok(Self { x, y })
    }

    pub const fn x(self) -> f64 {
        self.x
    }

    pub const fn y(self) -> f64 {
        self.y
    }
}

impl<'de> Deserialize<'de> for MediaPoint {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct RawPoint {
            x: f64,
            y: f64,
        }
        let raw = RawPoint::deserialize(deserializer)?;
        Self::new(raw.x, raw.y).map_err(serde::de::Error::custom)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReviewMomentSummary {
    pub moment_number: u32,
    pub resolution: ReviewResolution,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<MediaPoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timestamp_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at_ms: Option<i64>,
}

/// Cross-app review reference pointing to the single authoritative resolution owner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewLinkRef {
    pub uri: LightworkUri,
    pub owner_app: AppKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_uri: Option<LightworkUri>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<ReviewResolution>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EmbedCard {
    pub uri: LightworkUri,
    pub app: AppKind,
    pub kind: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aspect_ratio: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub badges: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<ReviewMomentSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolveUriRequest {
    pub uri: LightworkUri,
}

/// Local socket RPC response with invariant enforced at construction and deserialization:
/// `card` is `Some` if and only if `state == CardState::Loaded`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ResolveUriResponse {
    state: CardState,
    #[serde(skip_serializing_if = "Option::is_none")]
    card: Option<EmbedCard>,
}

impl ResolveUriResponse {
    pub const fn loaded(card: EmbedCard) -> Self {
        Self {
            state: CardState::Loaded,
            card: Some(card),
        }
    }

    pub const fn deleted() -> Self {
        Self {
            state: CardState::Deleted,
            card: None,
        }
    }

    pub const fn no_access() -> Self {
        Self {
            state: CardState::NoAccess,
            card: None,
        }
    }

    pub const fn offline() -> Self {
        Self {
            state: CardState::Offline,
            card: None,
        }
    }

    pub fn from_parts(state: CardState, card: Option<EmbedCard>) -> Result<Self, ProtoError> {
        match (state, card) {
            (CardState::Loaded, Some(c)) => Ok(Self::loaded(c)),
            (CardState::Deleted, None) => Ok(Self::deleted()),
            (CardState::NoAccess, None) => Ok(Self::no_access()),
            (CardState::Offline, None) => Ok(Self::offline()),
            _ => Err(ProtoError::CardStateMismatch),
        }
    }

    pub const fn state(&self) -> CardState {
        self.state
    }

    pub const fn card(&self) -> Option<&EmbedCard> {
        self.card.as_ref()
    }

    pub fn into_card(self) -> Option<EmbedCard> {
        self.card
    }
}

impl<'de> Deserialize<'de> for ResolveUriResponse {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct RawResponse {
            state: CardState,
            #[serde(default)]
            card: Option<EmbedCard>,
        }
        let raw = RawResponse::deserialize(deserializer)?;
        Self::from_parts(raw.state, raw.card).map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_card(uri: LightworkUri) -> EmbedCard {
        EmbedCard {
            uri,
            app: AppKind::Morral,
            kind: "review".into(),
            title: "Lighting pass critique".into(),
            subtitle: Some("Moment 3".into()),
            thumbnail_url: None,
            thumbnail_sha256: Some("a".repeat(64)),
            aspect_ratio: Some(16.0 / 9.0),
            updated_at_ms: Some(1_764_614_400_000),
            badges: vec!["open".into()],
            review: Some(ReviewMomentSummary {
                moment_number: 3,
                resolution: ReviewResolution::Open,
                summary: Some("Warm up rim light on left".into()),
                reply: None,
                anchor: Some(MediaPoint::new(0.35, 0.42).unwrap()),
                timestamp_ms: Some(14_200),
                author_name: Some("Mina".into()),
                updated_at_ms: Some(1_764_614_400_000),
            }),
        }
    }

    #[test]
    fn serializes_card_states_and_review_resolutions() {
        assert_eq!(
            serde_json::to_string(&CardState::Loaded).unwrap(),
            "\"loaded\""
        );
        assert_eq!(
            serde_json::to_string(&CardState::Deleted).unwrap(),
            "\"deleted\""
        );
        assert_eq!(
            serde_json::to_string(&CardState::NoAccess).unwrap(),
            "\"no_access\""
        );
        assert_eq!(
            serde_json::to_string(&CardState::Offline).unwrap(),
            "\"offline\""
        );

        assert_eq!(
            serde_json::to_string(&ReviewResolution::Open).unwrap(),
            "\"open\""
        );
        assert_eq!(
            serde_json::to_string(&ReviewResolution::Done).unwrap(),
            "\"done\""
        );
        assert_eq!(
            serde_json::to_string(&ReviewResolution::WontDo).unwrap(),
            "\"wont_do\""
        );
    }

    #[test]
    fn validates_media_point_bounds_on_construction_and_deserialization() {
        assert!(MediaPoint::new(0.0, 1.0).is_ok());
        assert!(MediaPoint::new(0.5, 0.25).is_ok());
        assert!(MediaPoint::new(-0.01, 0.5).is_err());
        assert!(MediaPoint::new(0.5, 1.01).is_err());
        assert!(MediaPoint::new(f64::NAN, 0.5).is_err());
        assert!(MediaPoint::new(f64::INFINITY, 0.5).is_err());

        let ok: MediaPoint = serde_json::from_str(r#"{"x":0.25,"y":0.75}"#).unwrap();
        assert_eq!(ok.x(), 0.25);
        assert_eq!(ok.y(), 0.75);
        assert!(serde_json::from_str::<MediaPoint>(r#"{"x":1.2,"y":0.5}"#).is_err());
        assert!(serde_json::from_str::<MediaPoint>(r#"{"x":-0.1,"y":0.5}"#).is_err());
    }

    #[test]
    fn round_trips_resolve_rpc_and_review_types() {
        let uri = LightworkUri::morral_review("bag-1", "rev-2", Some(3)).unwrap();
        let req = ResolveUriRequest { uri: uri.clone() };
        let req_json = serde_json::to_string(&req).unwrap();
        assert_eq!(
            req_json,
            r#"{"uri":"https://lightwork.run/r/morral/bag/bag-1/review/rev-2#m=3"}"#
        );
        let parsed_req: ResolveUriRequest = serde_json::from_str(&req_json).unwrap();
        assert_eq!(parsed_req, req);

        // Alias URIs normalize automatically during request deserialization.
        let alias_req: ResolveUriRequest =
            serde_json::from_str(r#"{"uri":"lightwork://guston/studio/s1/painting/p1"}"#).unwrap();
        assert_eq!(
            alias_req.uri.canonical_url(),
            "https://lightwork.run/r/guston/studio/s1/painting/p1"
        );

        let resp = ResolveUriResponse::loaded(sample_card(uri.clone()));
        assert_eq!(resp.state(), CardState::Loaded);
        assert!(resp.card().is_some());
        let resp_json = serde_json::to_string(&resp).unwrap();
        let parsed_resp: ResolveUriResponse = serde_json::from_str(&resp_json).unwrap();
        assert_eq!(parsed_resp, resp);

        let no_access: ResolveUriResponse =
            serde_json::from_str(r#"{"state":"no_access"}"#).unwrap();
        assert_eq!(no_access, ResolveUriResponse::no_access());
        let deleted_null: ResolveUriResponse =
            serde_json::from_str(r#"{"state":"deleted","card":null}"#).unwrap();
        assert_eq!(deleted_null, ResolveUriResponse::deleted());

        let link = ReviewLinkRef {
            uri,
            owner_app: AppKind::Morral,
            target_uri: Some(LightworkUri::guston_graph_take("st-1", "gr-1", "tk-9").unwrap()),
            resolution: Some(ReviewResolution::WontDo),
        };
        let link_json = serde_json::to_string(&link).unwrap();
        let parsed_link: ReviewLinkRef = serde_json::from_str(&link_json).unwrap();
        assert_eq!(parsed_link, link);
    }

    #[test]
    fn rejects_invalid_resolve_uri_response_states_on_deserialize() {
        let uri = LightworkUri::morral_review("bag-1", "rev-2", Some(3)).unwrap();
        let card_json = serde_json::to_string(&sample_card(uri)).unwrap();

        assert!(serde_json::from_str::<ResolveUriResponse>(r#"{"state":"loaded"}"#).is_err());
        assert!(
            serde_json::from_str::<ResolveUriResponse>(r#"{"state":"loaded","card":null}"#)
                .is_err()
        );
        for non_loaded in ["deleted", "no_access", "offline"] {
            let payload = format!(r#"{{"state":"{non_loaded}","card":{card_json}}}"#);
            assert!(
                serde_json::from_str::<ResolveUriResponse>(&payload).is_err(),
                "expected deserialization error for {non_loaded} with card"
            );
        }
        assert_eq!(
            ResolveUriResponse::from_parts(CardState::Loaded, None),
            Err(ProtoError::CardStateMismatch)
        );
    }
}
