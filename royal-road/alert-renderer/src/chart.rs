//! Draws the rule's series, its threshold and the firing interval as a PNG
//! sized for a Discord embed (dark theme), in-process with tiny-skia and an
//! embedded font.

use std::borrow::Cow;

use ab_glyph::{Font, FontRef, PxScale, ScaleFont, point};
use tiny_skia::{Color, Paint, PathBuilder, Pixmap, Rect, Stroke, StrokeDash, Transform};

use crate::expr::{CmpOp, Matching};
use crate::fetch::Series;
use crate::labels;
use crate::payload::{Labels, Severity};
use crate::time::{self, Millis};

static FONT: &[u8] = include_bytes!("../assets/DejaVuSans-subset.ttf");

const W: u32 = 800;
const H: u32 = 400;
const LEFT: f32 = 100.0;
const RIGHT: f32 = 24.0;
const TOP: f32 = 72.0;
const BOTTOM: f32 = 48.0;
const TEXT_PX: f32 = 24.0;

/// Discord's dark embed background, so the image blends in.
const BG: Rgb = Rgb(0x2b, 0x2d, 0x31);
const GRID: Rgb = Rgb(0x3f, 0x41, 0x47);
const TEXT: Rgb = Rgb(0xb5, 0xba, 0xc1);
const TEXT_STRONG: Rgb = Rgb(0xdb, 0xde, 0xe1);
const OTHER: Rgb = Rgb(0x5c, 0x5f, 0x66);
/// Categorical order checked with the dataviz validator against BG (CVD ΔE >= 9.4);
/// red and yellow stay free for thresholds.
const PALETTE: [Rgb; 6] = [
    Rgb(0x39, 0x87, 0xe5),
    Rgb(0xd9, 0x59, 0x26),
    Rgb(0x19, 0x9e, 0x70),
    Rgb(0x90, 0x85, 0xe9),
    Rgb(0xd5, 0x51, 0x81),
    Rgb(0x0c, 0xa3, 0x0c),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

pub fn severity_colour(s: Severity) -> Rgb {
    match s {
        Severity::Critical => Rgb(0xd0, 0x3b, 0x3b),
        Severity::Warning => Rgb(0xfa, 0xb2, 0x19),
        Severity::Info => Rgb(0x94, 0x9b, 0xa4),
    }
}

pub struct Spec<'a> {
    pub start: Millis,
    pub end: Millis,
    pub severity: Severity,
    /// Each alert's firing interval; `None` = still firing.
    pub firing: Vec<(Millis, Option<Millis>)>,
    pub primary: Vec<Series>,
    pub primary_name: String,
    pub threshold_series: Vec<Series>,
    pub threshold_name: String,
    pub scalars: Vec<(CmpOp, f64)>,
    /// The notification's alerts; series with their labels are highlighted.
    pub alerts: Vec<&'a Labels>,
    pub max_series: usize,
}

#[derive(Debug)]
pub struct Line<'a> {
    pub series: Cow<'a, Series>,
    pub colour: Rgb,
    pub dashed: bool,
    /// In the legend when set.
    pub label: Option<String>,
}

/// A series belongs to an alert when every one of its labels has the same
/// value on the alert (the alert adds rule labels on top).
fn belongs(series: &Labels, alert: &Labels) -> bool {
    // Rule labels such as `prometheus` override the series' own.
    series.iter().all(|(k, v)| labels::is_dropped(k) || alert.get(k) == Some(v))
}

fn belongs_loosely(series: &Labels, alert: &Labels) -> bool {
    series.iter().all(|(k, v)| labels::is_dropped(k) || labels::is_folded(k) || alert.get(k) == Some(v))
}

/// Whether a series of an `and`/`unless` guard matches the alert under the
/// operator's matching. Without `on (...)`, scrape labels are ignored, as
/// when colouring series.
pub fn guard_matches(series: &Labels, alert: &Labels, matching: &Matching) -> bool {
    match matching {
        Matching::On(keys) => keys.iter().all(|k| series.get(k) == alert.get(k)),
        Matching::Ignoring(keys) => series.iter().all(|(k, v)| {
            labels::is_dropped(k) || labels::is_folded(k) || keys.contains(k) || alert.get(k) == Some(v)
        }),
        Matching::All => belongs_loosely(series, alert),
    }
}

fn peak(s: &Series) -> f64 {
    s.points.iter().map(|p| p.1).fold(f64::MIN, f64::max)
}

/// Series joined where one ends before the next begins and their labels
/// agree wherever both have one: a relabel that adds or drops a label ends a
/// series and starts another for the same thing. A joined series keeps the
/// labels its pieces share; series that overlap in time stay apart.
fn join_in_time(mut group: Vec<&Series>) -> Vec<Cow<'_, Series>> {
    let first = |s: &Series| s.points.first().map_or(0, |p| p.0);
    let last = |s: &Series| s.points.last().map_or(0, |p| p.0);
    let agree = |a: &Series, b: &Series| a.labels.iter().all(|(k, v)| b.labels.get(k).is_none_or(|w| w == v));
    group.sort_by_key(|s| first(s));
    let mut chains: Vec<Vec<&Series>> = Vec::new();
    for s in group {
        let follows = |c: &&mut Vec<&Series>| {
            c.last().is_some_and(|l| last(l) < first(s)) && c.iter().all(|p| agree(p, s))
        };
        match chains.iter_mut().find(follows) {
            Some(c) => c.push(s),
            None => chains.push(vec![s]),
        }
    }
    chains
        .into_iter()
        .map(|c| {
            if let [one] = c[..] {
                return Cow::Borrowed(one);
            }
            let mut labels = c[0].labels.clone();
            labels.retain(|k, v| c.iter().all(|s| s.labels.get(k) == Some(v)));
            let points = c.iter().flat_map(|s| s.points.iter().copied()).collect();
            Cow::Owned(Series { labels, points })
        })
        .collect()
}

/// The lines to draw, back to front, and how many series (joined as
/// lines are) are not drawn. Series of the notification's alerts get colours in alert order
/// (if none match, the highest do); other series are drawn faint, the
/// highest `max_series` of them. A series that continues another under new
/// labels is drawn as one line with it. Threshold series are dashed in the
/// colour of the series they match.
pub fn lines<'a>(spec: &'a Spec) -> (Vec<Line<'a>>, usize) {
    let mut taken: Vec<&Series> = Vec::new();
    let mut groups: Vec<Vec<&Series>> = Vec::new();
    // Exact first; if no series matches, without scrape labels (`instance`,
    // `job`...), which differ when the alert came from another scrape.
    for strict in [true, false] {
        for alert in &spec.alerts {
            let mut group = Vec::new();
            for s in &spec.primary {
                let ok = if strict { belongs(&s.labels, alert) } else { belongs_loosely(&s.labels, alert) };
                if ok && !taken.iter().any(|c| std::ptr::eq(*c, s)) {
                    taken.push(s);
                    group.push(s);
                }
            }
            if !group.is_empty() {
                groups.push(group);
            }
        }
        if !groups.is_empty() {
            break;
        }
    }
    let mut coloured: Vec<Cow<Series>> = groups.into_iter().flat_map(join_in_time).collect();
    let rest: Vec<&Series> =
        spec.primary.iter().filter(|s| !taken.iter().any(|c| std::ptr::eq(*c, *s))).collect();
    let mut others = join_in_time(rest);
    others.sort_by(|a, b| peak(b).total_cmp(&peak(a)));
    if coloured.is_empty() {
        let n = spec.max_series.min(PALETTE.len()).min(others.len());
        coloured = others.drain(..n).collect();
    }
    let undrawn = coloured.len().saturating_sub(PALETTE.len()) + others.len().saturating_sub(spec.max_series);
    coloured.truncate(PALETTE.len());

    let mut out = Vec::new();
    for s in others.into_iter().take(spec.max_series) {
        out.push(Line { series: s, colour: OTHER, dashed: false, label: None });
    }
    let names = legend_names(
        &coloured.iter().map(|s| &s.labels).collect::<Vec<_>>(),
        &spec.primary,
        &spec.primary_name,
    );
    let mut dashed_drawn = false;
    for (i, (s, name)) in coloured.into_iter().zip(names).enumerate() {
        let colour = PALETTE[i];
        for t in spec
            .threshold_series
            .iter()
            .filter(|t| belongs(&t.labels, &s.labels) || belongs(&s.labels, &t.labels))
        {
            out.push(Line { series: Cow::Borrowed(t), colour, dashed: true, label: None });
            dashed_drawn = true;
        }
        out.push(Line { series: s, colour, dashed: false, label: Some(name) });
    }
    if !dashed_drawn && spec.threshold_series.len() <= 3 {
        for t in &spec.threshold_series {
            out.push(Line { series: Cow::Borrowed(t), colour: TEXT, dashed: true, label: None });
        }
    }
    (out, undrawn)
}

/// Legend text: the value of the label that tells the coloured lines apart
/// from the most series, the PVC rather than its namespace, and a second
/// label only when one leaves two lines with the same name. Identifying
/// labels come before scrape labels. Without such labels, the query's metric.
fn legend_names(coloured: &[&Labels], all: &[Series], fallback: &str) -> Vec<String> {
    let mut keys: Vec<&str> = coloured.iter().flat_map(|s| s.keys().map(String::as_str)).collect();
    keys.sort();
    keys.dedup();
    // One line is told apart from every series; several, from each other.
    let pool: Vec<&Labels> =
        if coloured.len() > 1 { coloured.to_vec() } else { all.iter().map(|s| &s.labels).collect() };
    let distinct = |k: &str| {
        let mut v: Vec<Option<&String>> = pool.iter().map(|s| s.get(k)).collect();
        v.sort();
        v.dedup();
        v.len()
    };
    let mut candidates: Vec<&str> =
        keys.into_iter().filter(|k| !labels::is_dropped(k) && distinct(k) > 1).collect();
    candidates.sort_by_key(|k| (labels::is_folded(k), std::cmp::Reverse(distinct(k)), labels::rank(k)));
    let name = |chosen: &[&str], s: &Labels| {
        let v: Vec<&str> = chosen.iter().filter_map(|k| s.get(*k)).map(String::as_str).collect();
        if v.is_empty() { fallback.to_string() } else { v.join(" / ") }
    };
    let unique = |chosen: &[&str]| {
        let names: Vec<String> = coloured.iter().map(|s| name(chosen, s)).collect();
        names.iter().enumerate().all(|(i, n)| !names[..i].contains(n))
    };
    let mut chosen: Vec<&str> = candidates.iter().copied().take(1).collect();
    if !unique(&chosen)
        && let Some(k) = candidates.iter().skip(1).find(|k| unique(&[chosen[0], **k]))
    {
        chosen.push(k);
    }
    let names: Vec<String> = coloured.iter().map(|s| name(&chosen, s)).collect();
    // Sibling pods share a long prefix: `sentry-snuba-consumer-...` and
    // `sentry-snuba-metrics-consumer-...` become `…consumer-...`, `…metrics-...`,
    // unless that would leave names that are the same or too short to read.
    let prefix = common_prefix(&names);
    let strip = prefix >= 8 && unique(&chosen) && names.iter().all(|n| n.len() - prefix >= 4);
    names
        .iter()
        .map(|n| if strip { format!("…{}", &n[prefix..]) } else { n.clone() })
        .map(|n| shorten(&n, 34))
        .collect()
}

/// `s` cut to `max` characters in the middle, where names repeat least:
/// `vmselect-cachedir…metrics-k8s-stack-0`.
fn shorten(s: &str, max: usize) -> String {
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    let tail = (max - 1) / 2;
    let head = max - 1 - tail;
    let mut out: String = s.chars().take(head).collect();
    out.push('…');
    out.extend(s.chars().skip(n - tail));
    out
}

/// The length of the common prefix of `names`, cut after a `-`, `_` or `/`.
fn common_prefix(names: &[String]) -> usize {
    let [first, rest @ ..] = names else { return 0 };
    if rest.is_empty() {
        return 0;
    }
    let mut len = first.len();
    for n in rest {
        len = first.bytes().zip(n.bytes()).take(len).take_while(|(a, b)| a == b).count();
    }
    first[..len].rfind(['-', '_', '/']).map_or(0, |i| i + 1)
}

/// Where each legend entry goes: `(x, row)`, in up to three rows, the first
/// shortened by the notes on its right. Entries that do not fit are left out.
fn legend_layout(widths: &[f32], notes_w: f32) -> Vec<(f32, usize)> {
    let (left, right) = (LEFT, W as f32 - RIGHT);
    let mut out = Vec::new();
    let (mut x, mut row) = (left, 0);
    for w in widths {
        let limit = if row == 0 { right - notes_w } else { right };
        if x + w > limit {
            row += 1;
            x = left;
        }
        if row > 2 || x + w > right {
            break;
        }
        out.push((x, row));
        x += w;
    }
    out
}

pub fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut t: String = s.chars().take(max.saturating_sub(1)).collect();
    t.push('…');
    t
}

/// The metric a query is mostly about, for legends: the first identifier
/// that is neither a function call nor a keyword.
pub fn query_name(q: &str) -> String {
    const KEYWORDS: &[&str] = &[
        "by",
        "without",
        "on",
        "ignoring",
        "group_left",
        "group_right",
        "bool",
        "and",
        "or",
        "unless",
        "offset",
        "default",
        "if",
        "ifnot",
        "inf",
        "nan",
    ];
    let b = q.as_bytes();
    let mut i = 0;
    let mut depth_brace = 0;
    while i < b.len() {
        let c = b[i];
        match c {
            b'{' => depth_brace += 1,
            b'}' => depth_brace -= 1,
            b'"' | b'\'' | b'`' => {
                i += 1;
                while i < b.len() && b[i] != c {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
            }
            b'[' => {
                while i < b.len() && b[i] != b']' {
                    i += 1;
                }
            }
            _ if depth_brace == 0 && (c.is_ascii_alphabetic() || c == b'_' || c == b':') => {
                let start = i;
                while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_' || b[i] == b':') {
                    i += 1;
                }
                let word = &q[start..i];
                let next = q[i..].trim_start();
                let prev_by = q[..start].trim_end().ends_with(['(', ',']) && is_label_list(q, start);
                let next_word: String =
                    next.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
                let aggregation =
                    next_word.eq_ignore_ascii_case("by") || next_word.eq_ignore_ascii_case("without");
                if !next.starts_with('(')
                    && !aggregation
                    && !KEYWORDS.contains(&word.to_ascii_lowercase().as_str())
                    && !prev_by
                {
                    return word.to_string();
                }
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    truncate(q.trim(), 40)
}

/// `true` when `pos` is inside `by (...)`, `on (...)` and the like.
fn is_label_list(q: &str, pos: usize) -> bool {
    let before = &q[..pos];
    let Some(open) = before.rfind('(') else { return false };
    if before[open..].contains(')') {
        return false;
    }
    let head = before[..open].trim_end();
    ["by", "without", "on", "ignoring", "group_left", "group_right"].iter().any(|k| {
        head.len() >= k.len()
            && head[head.len() - k.len()..].eq_ignore_ascii_case(k)
            && !head[..head.len() - k.len()].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// A short form for axes and legends: 0.02, 1.5k, 3.2M, 2.1G.
pub fn format_value(v: f64) -> String {
    let a = v.abs();
    let (scaled, unit) = if a >= 1e12 {
        (v / 1e12, "T")
    } else if a >= 1e9 {
        (v / 1e9, "G")
    } else if a >= 1e6 {
        (v / 1e6, "M")
    } else if a >= 1e4 {
        (v / 1e3, "k")
    } else {
        (v, "")
    };
    let digits = if scaled.abs() >= 100.0 || scaled == scaled.trunc() {
        0
    } else if scaled.abs() >= 10.0 {
        1
    } else if scaled.abs() >= 1.0 {
        2
    } else {
        // Three significant digits below 1.
        (2 - scaled.abs().log10().floor() as i32).clamp(0, 9) as usize
    };
    let s = format!("{scaled:.digits$}");
    let s = if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.').to_string() } else { s };
    format!("{s}{unit}")
}

fn nice_step(range: f64, ticks: f64) -> f64 {
    let raw = range / ticks;
    let mag = 10f64.powf(raw.log10().floor());
    let f = raw / mag;
    let nice = if f <= 1.0 {
        1.0
    } else if f <= 2.0 {
        2.0
    } else if f <= 2.5 {
        2.5
    } else if f <= 5.0 {
        5.0
    } else {
        10.0
    };
    nice * mag
}

/// The y range: all drawn values and thresholds, padded, from 0 when the
/// data is non-negative and not far from it.
fn y_range(lines: &[Line], scalars: &[(CmpOp, f64)]) -> (f64, f64) {
    let values =
        lines.iter().flat_map(|l| l.series.points.iter().map(|p| p.1)).chain(scalars.iter().map(|s| s.1));
    let (mut lo, mut hi) =
        values.filter(|v| v.is_finite()).fold((f64::MAX, f64::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)));
    if lo > hi {
        return (0.0, 1.0);
    }
    if lo >= 0.0 && lo <= (hi - lo) {
        lo = 0.0;
    }
    if hi == lo {
        let pad = if hi == 0.0 { 1.0 } else { hi.abs() * 0.1 };
        return (lo - if lo == 0.0 { 0.0 } else { pad }, hi + pad);
    }
    let pad = (hi - lo) * 0.08;
    hi += pad;
    if lo != 0.0 {
        lo -= pad;
    }
    (lo, hi)
}

struct Canvas {
    pixmap: Pixmap,
    font: FontRef<'static>,
}

impl Canvas {
    fn paint(colour: Rgb, alpha: u8) -> Paint<'static> {
        let mut p = Paint::default();
        p.set_color_rgba8(colour.0, colour.1, colour.2, alpha);
        p.anti_alias = true;
        p
    }

    fn rect(&mut self, x: f32, y: f32, w: f32, h: f32, colour: Rgb, alpha: u8) {
        if let Some(r) = Rect::from_xywh(x, y, w.max(0.5), h.max(0.5)) {
            self.pixmap.fill_rect(r, &Self::paint(colour, alpha), Transform::identity(), None);
        }
    }

    fn polyline(&mut self, pts: &[(f32, f32)], colour: Rgb, alpha: u8, width: f32, dashed: bool) {
        let mut pb = PathBuilder::new();
        for (i, (x, y)) in pts.iter().enumerate() {
            if i == 0 { pb.move_to(*x, *y) } else { pb.line_to(*x, *y) }
        }
        if pts.len() == 1 {
            pb.line_to(pts[0].0 + 0.1, pts[0].1);
        }
        let Some(path) = pb.finish() else { return };
        let mut stroke = Stroke { width, line_join: tiny_skia::LineJoin::Round, ..Stroke::default() };
        stroke.line_cap = if pts.len() == 1 { tiny_skia::LineCap::Round } else { tiny_skia::LineCap::Butt };
        if dashed {
            stroke.dash = StrokeDash::new(vec![10.0, 7.0], 0.0);
        }
        self.pixmap.stroke_path(&path, &Self::paint(colour, alpha), &stroke, Transform::identity(), None);
    }

    fn text_width(&self, text: &str, px: f32) -> f32 {
        let f = self.font.as_scaled(PxScale::from(px));
        let mut w = 0.0;
        let mut prev = None;
        for c in text.chars() {
            let id = f.glyph_id(c);
            if let Some(p) = prev {
                w += f.kern(p, id);
            }
            w += f.h_advance(id);
            prev = Some(id);
        }
        w
    }

    /// Draws `text` with its baseline at `y`; `align` 0 = left, 0.5 = centre, 1 = right.
    fn text(&mut self, text: &str, x: f32, y: f32, px: f32, colour: Rgb, align: f32) {
        let x0 = x - self.text_width(text, px) * align;
        let scale = PxScale::from(px);
        let f = self.font.as_scaled(scale);
        let (w, h) = (self.pixmap.width() as i32, self.pixmap.height() as i32);
        let mut caret = x0;
        let mut prev = None;
        for c in text.chars() {
            let id = f.glyph_id(c);
            if let Some(p) = prev {
                caret += f.kern(p, id);
            }
            let glyph = id.with_scale_and_position(scale, point(caret, y));
            caret += f.h_advance(id);
            prev = Some(id);
            let Some(outline) = self.font.outline_glyph(glyph) else { continue };
            let bounds = outline.px_bounds();
            let pixels = self.pixmap.pixels_mut();
            outline.draw(|gx, gy, cov| {
                let (px_, py) = (bounds.min.x as i32 + gx as i32, bounds.min.y as i32 + gy as i32);
                if px_ < 0 || py < 0 || px_ >= w || py >= h {
                    return;
                }
                let p = &mut pixels[(py * w + px_) as usize];
                let a = cov.clamp(0.0, 1.0);
                let mix = |d: u8, s: u8| (s as f32 * a + d as f32 * (1.0 - a)).round() as u8;
                // The background is opaque, so premultiplied = straight here.
                *p = tiny_skia::PremultipliedColorU8::from_rgba(
                    mix(p.red(), colour.0),
                    mix(p.green(), colour.1),
                    mix(p.blue(), colour.2),
                    255,
                )
                .unwrap_or(*p);
            });
        }
    }
}

const TICK_STEPS_S: &[i64] =
    &[60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172_800, 604_800];

/// Renders the chart. Errors only if the canvas or font cannot be created.
pub fn render(spec: &Spec) -> Result<Vec<u8>, String> {
    let font = FontRef::try_from_slice(FONT).map_err(|e| e.to_string())?;
    let pixmap = Pixmap::new(W, H).ok_or("canvas")?;
    let mut c = Canvas { pixmap, font };
    c.pixmap.fill(Color::from_rgba8(BG.0, BG.1, BG.2, 255));

    let (lines, undrawn) = lines(spec);
    let mut notes = vec!["UTC".to_string()];
    if lines.iter().any(|l| l.dashed) {
        notes.push(format!("dashed: {}", truncate(&spec.threshold_name, 30)));
    }
    let others = lines.iter().filter(|l| l.colour == OTHER).count() + undrawn;
    if others > 0 {
        notes.push(format!("{others} other series"));
    }
    let notes = notes.join(" · ");
    let legend: Vec<(&Line, f32)> = lines
        .iter()
        .filter(|l| l.label.is_some())
        .map(|l| (l, 48.0 + c.text_width(l.label.as_deref().unwrap_or_default(), TEXT_PX)))
        .collect();
    let notes_w = c.text_width(&notes, TEXT_PX - 3.0) + 24.0;
    let placed = legend_layout(&legend.iter().map(|(_, w)| *w).collect::<Vec<_>>(), notes_w);
    let rows = placed.iter().map(|(_, r)| r + 1).max().unwrap_or(1);
    let top = TOP + 34.0 * (rows - 1) as f32;
    let (plot_l, plot_r, plot_t, plot_b) = (LEFT, W as f32 - RIGHT, top, H as f32 - BOTTOM);
    let (t0, t1) = (spec.start as f64, spec.end.max(spec.start + 1) as f64);
    let (y0, y1) = y_range(&lines, &spec.scalars);
    let sx = |t: f64| plot_l + ((t - t0) / (t1 - t0)) as f32 * (plot_r - plot_l);
    let sy = |v: f64| plot_b - ((v - y0) / (y1 - y0)) as f32 * (plot_b - plot_t);
    let sev = severity_colour(spec.severity);

    // Firing intervals.
    for (start, end) in &spec.firing {
        let a = sx((*start as f64).max(t0));
        let b = sx(end.map_or(t1, |e| (e as f64).min(t1)));
        if b > a {
            c.rect(a, plot_t, b - a, plot_b - plot_t, sev, 34);
            c.rect(a - 1.0, plot_t, 2.0, plot_b - plot_t, sev, 150);
        }
    }

    // Horizontal grid and y labels.
    let step = nice_step(y1 - y0, 4.0);
    let mut v = (y0 / step).ceil() * step;
    while v <= y1 + step * 1e-9 {
        let y = sy(v).round() + 0.5;
        c.rect(plot_l, y - 0.5, plot_r - plot_l, 1.0, GRID, 255);
        c.text(
            &format_value(if v.abs() < step * 1e-9 { 0.0 } else { v }),
            plot_l - 12.0,
            y + 8.0,
            TEXT_PX,
            TEXT,
            1.0,
        );
        v += step;
    }

    // Time axis.
    let span_s = ((t1 - t0) / 1000.0) as i64;
    let tick_s = TICK_STEPS_S.iter().copied().find(|s| span_s / s <= 6).unwrap_or(604_800);
    let mut t = (spec.start / 1000 / tick_s + 1) * tick_s * 1000;
    let multi_day = span_s > 86_400;
    while (t as f64) < t1 {
        let x = sx(t as f64);
        c.rect(x, plot_b, 1.0, 6.0, GRID, 255);
        let label = if multi_day && t % 86_400_000 == 0 { time::mmdd(t) } else { time::hhmm(t) };
        let half = c.text_width(&label, TEXT_PX) / 2.0;
        if x + half < W as f32 - 2.0 {
            c.text(&label, x, plot_b + 32.0, TEXT_PX, TEXT, 0.5);
        }
        t += tick_s * 1000;
    }
    c.rect(plot_l, plot_b, plot_r - plot_l, 1.0, OTHER, 255);

    // Series: faint ones first, coloured on top.
    for l in &lines {
        let pts = |s: &Series| -> Vec<Vec<(f32, f32)>> {
            // Break the line where samples are missing for more than 3 steps.
            let gap = (crate::fetch::step_secs(spec.start, spec.end) * 1000 * 3) as Millis;
            let mut runs: Vec<Vec<(f32, f32)>> = vec![];
            let mut last: Option<Millis> = None;
            for (t, v) in &s.points {
                if last.is_none_or(|l| t - l > gap) {
                    runs.push(vec![]);
                }
                runs.last_mut().unwrap().push((sx(*t as f64), sy(*v)));
                last = Some(*t);
            }
            runs
        };
        let (alpha, width) = if l.colour == OTHER { (200, 2.0) } else { (255, 3.0) };
        for run in pts(&l.series) {
            c.polyline(&run, l.colour, alpha, width, l.dashed);
        }
    }

    // Scalar thresholds, labelled at the left end.
    for (op, value) in &spec.scalars {
        if !value.is_finite() {
            continue;
        }
        let y = sy(*value);
        c.polyline(&[(plot_l, y), (plot_r, y)], sev, 255, 2.5, false);
        let label = format!("{} {}", op.symbol(), format_value(*value));
        let tw = c.text_width(&label, TEXT_PX);
        let ly = if y - plot_t > 34.0 { y - 9.0 } else { y + 27.0 };
        // At the left end: the right end is where the alert's series is.
        c.rect(plot_l + 2.0, ly - 22.0, tw + 12.0, 29.0, BG, 220);
        c.text(&label, plot_l + 8.0, ly, TEXT_PX, sev, 0.0);
    }

    // Legend across the top, notes on the right of the first row.
    for ((l, _), (x, row)) in legend.iter().zip(&placed) {
        let ly = 38.0 + 34.0 * *row as f32;
        c.polyline(&[(*x, ly - 8.0), (x + 20.0, ly - 8.0)], l.colour, 255, 4.0, false);
        c.text(l.label.as_deref().unwrap_or_default(), x + 28.0, ly, TEXT_PX, TEXT_STRONG, 0.0);
    }
    c.text(&notes, plot_r, 38.0, TEXT_PX - 3.0, TEXT, 1.0);
    if spec.primary.is_empty() {
        // On a plate, so the firing interval's edge does not run through it.
        let note = "no data in this window";
        let (x, y) = ((plot_l + plot_r) / 2.0, (plot_t + plot_b) / 2.0);
        let tw = c.text_width(note, TEXT_PX + 2.0);
        c.rect(x - tw / 2.0 - 12.0, y - 26.0, tw + 24.0, 38.0, BG, 255);
        c.text(note, x, y, TEXT_PX + 2.0, TEXT, 0.5);
    }

    c.pixmap.encode_png().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn series(pairs: &[(&str, &str)], values: &[f64]) -> Series {
        Series {
            labels: pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            points: values.iter().enumerate().map(|(i, v)| (i as Millis * 60_000, *v)).collect(),
        }
    }

    fn spec<'a>(primary: Vec<Series>, threshold_series: Vec<Series>, alerts: Vec<&'a Labels>) -> Spec<'a> {
        Spec {
            start: 0,
            end: 3_600_000,
            severity: Severity::Critical,
            firing: vec![(1_800_000, None)],
            primary,
            primary_name: "running".into(),
            threshold_series,
            threshold_name: "desired".into(),
            scalars: vec![],
            alerts,
            max_series: 8,
        }
    }

    #[test]
    fn the_alerts_series_are_coloured_the_rest_faint() {
        let alert: Labels = [("alertname", "X"), ("model", "b"), ("severity", "critical")]
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let s = spec(
            vec![
                series(&[("model", "a")], &[5.0]),
                series(&[("model", "b")], &[0.0]),
                series(&[("model", "c")], &[9.0]),
            ],
            vec![series(&[("model", "b")], &[1.0]), series(&[("model", "a")], &[1.0])],
            vec![&alert],
        );
        let (lines, undrawn) = lines(&s);
        assert_eq!(undrawn, 0);
        let coloured: Vec<_> = lines.iter().filter(|l| l.colour != OTHER).collect();
        assert_eq!(coloured.len(), 2);
        assert!(coloured[0].dashed && coloured[0].series.labels["model"] == "b");
        assert_eq!(coloured[1].label.as_deref(), Some("b"));
        assert_eq!(coloured[1].colour, PALETTE[0]);
        let faint: Vec<_> =
            lines.iter().filter(|l| l.colour == OTHER).map(|l| &l.series.labels["model"]).collect();
        assert_eq!(faint, ["c", "a"]);
    }

    #[test]
    fn without_a_match_the_highest_series_are_coloured_and_capped() {
        let many: Vec<Series> = (0..20).map(|i| series(&[("pod", &format!("p{i}"))], &[i as f64])).collect();
        let mut s = spec(many, vec![], vec![]);
        s.max_series = 4;
        let (lines, _) = lines(&s);
        let coloured: Vec<_> =
            lines.iter().filter(|l| l.colour != OTHER).map(|l| l.label.clone().unwrap()).collect();
        assert_eq!(coloured, ["p19", "p18", "p17", "p16"]);
        assert_eq!(lines.iter().filter(|l| l.colour == OTHER).count(), 4);
    }

    #[test]
    fn a_label_less_series_matches_every_alert() {
        let alert: Labels = [("alertname".to_string(), "X".to_string())].into();
        let s = spec(vec![series(&[], &[1.0])], vec![], vec![&alert]);
        let (lines, _) = lines(&s);
        assert_eq!(lines[0].label.as_deref(), Some("running"));
    }

    #[test]
    fn sibling_names_lose_their_common_prefix() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            common_prefix(&names(&["sentry-snuba-consumer-6f", "sentry-snuba-metrics-consumer-6f"])),
            13
        );
        assert_eq!(common_prefix(&names(&["abc", "abd"])), 0);
        assert_eq!(common_prefix(&names(&["only-one"])), 0);
    }

    #[test]
    fn legend_wraps_into_three_rows_at_most() {
        let placed = legend_layout(&[300.0; 8], 200.0);
        let rows: Vec<usize> = placed.iter().map(|(_, r)| *r).collect();
        assert_eq!(rows, [0, 1, 1, 2, 2], "the notes leave room for one entry on the first row");
        let placed = legend_layout(&[600.0], 200.0);
        assert_eq!(placed, [(LEFT, 1)], "an entry that would run into the notes starts the second row");
    }

    #[test]
    fn values() {
        assert_eq!(format_value(0.0), "0");
        assert_eq!(format_value(0.02), "0.02");
        assert_eq!(format_value(0.0234567), "0.0235");
        assert_eq!(format_value(1.5), "1.5");
        assert_eq!(format_value(12.26), "12.3");
        assert_eq!(format_value(250.0), "250");
        assert_eq!(format_value(15_300.0), "15.3k");
        assert_eq!(format_value(2_147_483_648.0), "2.15G");
        assert_eq!(format_value(-3.0), "-3");
    }

    #[test]
    fn query_names() {
        assert_eq!(
            query_name("max by (cluster_name, model_id) (gpustack:model_desired_instances{job=\"g\"})"),
            "gpustack:model_desired_instances"
        );
        assert_eq!(
            query_name("sum(rate(nginx_ingress_controller_requests{status=~\"5..\"}[5m]))"),
            "nginx_ingress_controller_requests"
        );
        assert_eq!(query_name("vector(1)"), "vector(1)");
    }

    #[test]
    fn renders_a_png() {
        let alert: Labels = [("model".to_string(), "b".to_string())].into();
        let mut s = spec(
            vec![
                series(&[("model", "b")], &[1.0, 1.0, 0.0, 0.0]),
                series(&[("model", "a")], &[2.0, 2.0, 2.0, 2.0]),
            ],
            vec![series(&[("model", "b")], &[1.0, 1.0, 1.0, 1.0])],
            vec![&alert],
        );
        s.scalars = vec![(CmpOp::Gt, 1.5)];
        let png = render(&s).unwrap();
        assert_eq!(&png[1..4], b"PNG");
        let decoded = Pixmap::decode_png(&png).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (W, H));
        // Something was drawn in the series colour.
        let p = PALETTE[0];
        assert!(decoded.pixels().iter().any(|px| (px.red(), px.green(), px.blue()) == (p.0, p.1, p.2)));
        render(&spec(vec![], vec![], vec![])).unwrap();
    }

    fn labels(pairs: &[(&str, &str)]) -> Labels {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn at(pairs: &[(&str, &str)], from_min: i64, values: &[f64]) -> Series {
        Series {
            labels: labels(pairs),
            points: values.iter().enumerate().map(|(i, v)| ((from_min + i as i64) * 60_000, *v)).collect(),
        }
    }

    const PVC: &str = "vmselect-cachedir-vmselect-vm-victoria-metrics-k8s-stack-0";

    #[test]
    fn a_series_continued_under_a_new_label_is_one_line() {
        // At 12:10 a relabel added `node`: the PVC's series ends and another begins.
        let alert = labels(&[
            ("alertname", "PersistentVolumeUsageNearFull"),
            ("namespace", "mon"),
            ("node", "m2"),
            ("persistentvolumeclaim", PVC),
        ]);
        let before = at(&[("namespace", "mon"), ("persistentvolumeclaim", PVC)], 0, &[0.1, 0.1]);
        let after =
            at(&[("namespace", "mon"), ("node", "m2"), ("persistentvolumeclaim", PVC)], 3, &[0.1, 0.85]);
        let other =
            |pvc: &str, from: i64| at(&[("namespace", "mon"), ("persistentvolumeclaim", pvc)], from, &[0.5]);
        let mut s = spec(vec![before, after, other("data-a", 0), other("data-b", 0)], vec![], vec![&alert]);
        s.primary.push(at(
            &[("namespace", "mon"), ("node", "m2"), ("persistentvolumeclaim", "data-a")],
            3,
            &[0.5],
        ));
        let (lines, undrawn) = lines(&s);
        assert_eq!(undrawn, 0);
        let coloured: Vec<_> = lines.iter().filter(|l| l.colour != OTHER).collect();
        assert_eq!(coloured.len(), 1, "one PVC, one line");
        assert_eq!(coloured[0].series.points.len(), 4);
        assert_eq!(
            coloured[0].series.labels,
            labels(&[("namespace", "mon"), ("persistentvolumeclaim", PVC)])
        );
        assert_eq!(
            coloured[0].label.as_deref(),
            Some("vmselect-cachedir…rics-k8s-stack-0"),
            "the PVC, not its namespace"
        );
        assert_eq!(
            lines.iter().filter(|l| l.colour == OTHER).count(),
            2,
            "data-a's two pieces are one faint line"
        );
    }

    #[test]
    fn series_of_one_alert_that_overlap_in_time_stay_apart() {
        let alert = labels(&[("namespace", "mon"), ("pod", "a")]);
        let both = |second_from: i64| {
            spec(
                vec![
                    at(&[("namespace", "mon")], 0, &[1.0, 1.0]),
                    at(&[("pod", "a")], second_from, &[2.0, 2.0]),
                ],
                vec![],
                vec![&alert],
            )
        };
        let coloured = |s: &Spec| lines(s).0.iter().filter(|l| l.colour != OTHER).count();
        assert_eq!(coloured(&both(1)), 2, "both belong to the alert, but overlap");
        assert_eq!(coloured(&both(2)), 1, "one after the other, labels agreeing");
        let s = spec(vec![at(&[("pod", "a")], 0, &[1.0]), at(&[("pod", "b")], 1, &[2.0])], vec![], vec![]);
        assert_eq!(lines(&s).0.len(), 2, "disagreeing labels are not joined, even one after the other");
    }

    #[test]
    fn legends_name_what_tells_lines_apart() {
        let all = |sets: &[&[(&str, &str)]]| sets.iter().map(|p| at(p, 0, &[1.0])).collect::<Vec<_>>();
        let series = all(&[
            &[("namespace", "mon"), ("persistentvolumeclaim", "vm-0")],
            &[("namespace", "mon"), ("persistentvolumeclaim", "vm-1")],
            &[("namespace", "db"), ("persistentvolumeclaim", "pg-0")],
        ]);
        let refs: Vec<&Labels> = series.iter().map(|s| &s.labels).collect();
        assert_eq!(legend_names(&refs[..2], &series, "m"), ["vm-0", "vm-1"], "the namespace is the same");
        assert_eq!(legend_names(&refs[2..], &series, "m"), ["pg-0"]);
        // When one label leaves two lines with the same name, a second tells them apart.
        let series = all(&[
            &[("namespace", "a"), ("pod", "web-0")],
            &[("namespace", "a"), ("pod", "web-1")],
            &[("namespace", "b"), ("pod", "web-0")],
        ]);
        let refs: Vec<&Labels> = series.iter().map(|s| &s.labels).collect();
        assert_eq!(legend_names(&refs, &series, "m"), ["a / web-0", "a / web-1", "b / web-0"]);
        // Never a bare common-suffix such as `…0`.
        let long = "sentry-seaweedfs-data-sentry-seaweedfs-filer";
        let series = all(&[&[("pod", &format!("{long}-0"))], &[("pod", &format!("{long}-1"))]]);
        let refs: Vec<&Labels> = series.iter().map(|s| &s.labels).collect();
        let names = legend_names(&refs, &series, "m");
        assert!(names.iter().all(|n| n.chars().count() > 4 && n.ends_with(['0', '1'])), "{names:?}");
    }

    #[test]
    fn guard_series_match_by_the_operators_labels() {
        let alert = labels(&[
            ("namespace", "mon"),
            ("persistentvolumeclaim", "p"),
            ("instance", "1.2.3.4"),
            ("node", "m2"),
        ]);
        let guard = labels(&[("namespace", "mon"), ("persistentvolumeclaim", "p"), ("instance", "5.6.7.8")]);
        assert!(guard_matches(&guard, &alert, &Matching::All), "scrape labels aside");
        assert!(!guard_matches(&labels(&[("persistentvolumeclaim", "q")]), &alert, &Matching::All));
        let on = Matching::On(vec!["namespace".into()]);
        assert!(guard_matches(&labels(&[("namespace", "mon"), ("extra", "x")]), &alert, &on));
        let ignoring = Matching::Ignoring(vec!["extra".into()]);
        assert!(guard_matches(&labels(&[("namespace", "mon"), ("extra", "x")]), &alert, &ignoring));
        assert!(!guard_matches(&labels(&[("namespace", "mon"), ("extra", "x")]), &alert, &Matching::All));
    }

    #[test]
    fn shortening_keeps_both_ends() {
        assert_eq!(shorten(PVC, 34), "vmselect-cachedir…rics-k8s-stack-0");
        assert_eq!(shorten("short", 34), "short");
    }
}
