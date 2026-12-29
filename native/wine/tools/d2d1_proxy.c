/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
 * https://github.com/gnh1201/welsonjs
 *
 * d2d1.dll proxy shim for Wine 10.0 + native Windows Server LTSC 2025 mshtml.dll.
 *
 * Wine 10.0's builtin d2d1.dll leaves three Direct2D paths used by IE9/Trident
 * CSS border-radius and panel rendering incomplete:
 *   1. ID2D1GeometrySink::AddArc only appends a straight line to the endpoint.
 *   2. ID2D1Geometry::CombineWithGeometry returns E_NOTIMPL for all geometry
 *      types, breaking rounded-rect clipping (INTERSECT) and exclusions.
 *   3. ID2D1RenderTarget::FillGeometry does not render ID2D1GeometryGroup
 *      children, causing mshtml's 4-side rounded border groups (panel cards,
 *      text inputs, and buttons) to vanish.
 *
 * This proxy forwards exports to d2d1_wine.dll (a copy of Wine's d2d1.dll) and
 * patches those COM vtable slots in-place via public factory APIs so all Wine
 * geometry objects remain native Wine instances.
 */

#define COBJMACROS
#define CINTERFACE
#include <windows.h>
#include <d2d1.h>
#include <d2d1_1.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static HMODULE g_real_d2d1 = NULL;
static LONG g_hooks_installed = 0;
static LONG g_dev_hooks_installed = 0;
static LONG g_dc_hooks_installed = 0;

static const IID MY_IID_ID2D1Factory1 = {
    0xbb12d362, 0xdaee, 0x4b9a, { 0xaa, 0x1d, 0x14, 0xba, 0x40, 0x1c, 0xfa, 0x1f }
};
static const IID MY_IID_ID2D1GeometryGroup = {
    0x2cd906a6, 0x12e2, 0x11dc, { 0x9f, 0xed, 0x00, 0x11, 0x43, 0xa0, 0x55, 0xf9 }
};

static HMODULE get_real_d2d1(void) {
    if (!g_real_d2d1) {
        g_real_d2d1 = LoadLibraryA("d2d1_wine.dll");
    }
    return g_real_d2d1;
}

static void patch_vtbl_slot(void **slot, void *fn) {
    DWORD old_prot = 0;
    if (VirtualProtect(slot, sizeof(void *), PAGE_READWRITE, &old_prot)) {
        *slot = fn;
        VirtualProtect(slot, sizeof(void *), old_prot, &old_prot);
    }
}

/* ---- Per-sink current point tracking for ID2D1GeometrySink::AddArc ---- */
typedef struct {
    ID2D1GeometrySink *sink;
    D2D1_POINT_2F pt;
    int valid;
} SinkTrack;

static SinkTrack g_sink_track[32];
static CRITICAL_SECTION g_track_cs;

static void track_set(ID2D1GeometrySink *sink, D2D1_POINT_2F pt) {
    EnterCriticalSection(&g_track_cs);
    for (int i = 0; i < 32; i++) {
        if (g_sink_track[i].valid && g_sink_track[i].sink == sink) {
            g_sink_track[i].pt = pt;
            LeaveCriticalSection(&g_track_cs);
            return;
        }
    }
    for (int i = 0; i < 32; i++) {
        if (!g_sink_track[i].valid) {
            g_sink_track[i].sink = sink;
            g_sink_track[i].pt = pt;
            g_sink_track[i].valid = 1;
            LeaveCriticalSection(&g_track_cs);
            return;
        }
    }
    g_sink_track[0].sink = sink;
    g_sink_track[0].pt = pt;
    g_sink_track[0].valid = 1;
    LeaveCriticalSection(&g_track_cs);
}

static int track_get(ID2D1GeometrySink *sink, D2D1_POINT_2F *out) {
    EnterCriticalSection(&g_track_cs);
    for (int i = 0; i < 32; i++) {
        if (g_sink_track[i].valid && g_sink_track[i].sink == sink) {
            *out = g_sink_track[i].pt;
            LeaveCriticalSection(&g_track_cs);
            return 1;
        }
    }
    LeaveCriticalSection(&g_track_cs);
    return 0;
}

static void track_clear(ID2D1GeometrySink *sink) {
    EnterCriticalSection(&g_track_cs);
    for (int i = 0; i < 32; i++) {
        if (g_sink_track[i].valid && g_sink_track[i].sink == sink) {
            g_sink_track[i].valid = 0;
        }
    }
    LeaveCriticalSection(&g_track_cs);
}

/* ---- ID2D1GeometrySink hooks ---- */
static void (STDMETHODCALLTYPE *orig_BeginFigure)(ID2D1SimplifiedGeometrySink *, D2D1_POINT_2F, D2D1_FIGURE_BEGIN) = NULL;
static void (STDMETHODCALLTYPE *orig_AddLines)(ID2D1SimplifiedGeometrySink *, const D2D1_POINT_2F *, UINT32) = NULL;
static void (STDMETHODCALLTYPE *orig_AddBeziers)(ID2D1SimplifiedGeometrySink *, const D2D1_BEZIER_SEGMENT *, UINT32) = NULL;
static void (STDMETHODCALLTYPE *orig_EndFigure)(ID2D1SimplifiedGeometrySink *, D2D1_FIGURE_END) = NULL;
static void (STDMETHODCALLTYPE *orig_AddLine)(ID2D1GeometrySink *, D2D1_POINT_2F) = NULL;
static void (STDMETHODCALLTYPE *orig_AddBezier)(ID2D1GeometrySink *, const D2D1_BEZIER_SEGMENT *) = NULL;
static void (STDMETHODCALLTYPE *orig_AddQuadraticBezier)(ID2D1GeometrySink *, const D2D1_QUADRATIC_BEZIER_SEGMENT *) = NULL;
static void (STDMETHODCALLTYPE *orig_AddQuadraticBeziers)(ID2D1GeometrySink *, const D2D1_QUADRATIC_BEZIER_SEGMENT *, UINT32) = NULL;

static void STDMETHODCALLTYPE hook_BeginFigure(ID2D1SimplifiedGeometrySink *self, D2D1_POINT_2F startPoint, D2D1_FIGURE_BEGIN figureBegin) {
    track_set((ID2D1GeometrySink *)self, startPoint);
    orig_BeginFigure(self, startPoint, figureBegin);
}

static void STDMETHODCALLTYPE hook_AddLines(ID2D1SimplifiedGeometrySink *self, const D2D1_POINT_2F *points, UINT32 count) {
    if (points && count > 0) track_set((ID2D1GeometrySink *)self, points[count - 1]);
    orig_AddLines(self, points, count);
}

static void STDMETHODCALLTYPE hook_AddBeziers(ID2D1SimplifiedGeometrySink *self, const D2D1_BEZIER_SEGMENT *beziers, UINT32 count) {
    if (beziers && count > 0) track_set((ID2D1GeometrySink *)self, beziers[count - 1].point3);
    orig_AddBeziers(self, beziers, count);
}

static void STDMETHODCALLTYPE hook_EndFigure(ID2D1SimplifiedGeometrySink *self, D2D1_FIGURE_END figureEnd) {
    track_clear((ID2D1GeometrySink *)self);
    orig_EndFigure(self, figureEnd);
}

static void STDMETHODCALLTYPE hook_AddLine(ID2D1GeometrySink *self, D2D1_POINT_2F point) {
    track_set(self, point);
    orig_AddLine(self, point);
}

static void STDMETHODCALLTYPE hook_AddBezier(ID2D1GeometrySink *self, const D2D1_BEZIER_SEGMENT *bezier) {
    if (bezier) track_set(self, bezier->point3);
    orig_AddBezier(self, bezier);
}

static void STDMETHODCALLTYPE hook_AddQuadraticBezier(ID2D1GeometrySink *self, const D2D1_QUADRATIC_BEZIER_SEGMENT *bezier) {
    if (bezier) track_set(self, bezier->point2);
    orig_AddQuadraticBezier(self, bezier);
}

static void STDMETHODCALLTYPE hook_AddQuadraticBeziers(ID2D1GeometrySink *self, const D2D1_QUADRATIC_BEZIER_SEGMENT *beziers, UINT32 count) {
    if (beziers && count > 0) track_set(self, beziers[count - 1].point2);
    orig_AddQuadraticBeziers(self, beziers, count);
}

static double vec_angle(double ux, double uy, double vx, double vy) {
    double dot = ux * vx + uy * vy;
    double len = sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    if (len == 0.0) return 0.0;
    double c = dot / len;
    if (c < -1.0) c = -1.0;
    if (c > 1.0) c = 1.0;
    double ang = acos(c);
    if (ux * vy - uy * vx < 0.0) ang = -ang;
    return ang;
}

/* W3C SVG F.6.5/F.6.6 elliptical arc to cubic Bezier conversion */
static void STDMETHODCALLTYPE hook_AddArc(ID2D1GeometrySink *self, const D2D1_ARC_SEGMENT *arc) {
    if (!arc) return;
    D2D1_POINT_2F p0;
    if (!track_get(self, &p0)) {
        orig_AddLine(self, arc->point);
        track_set(self, arc->point);
        return;
    }

    double x1 = p0.x, y1 = p0.y;
    double x2 = arc->point.x, y2 = arc->point.y;
    double rx = fabs((double)arc->size.width);
    double ry = fabs((double)arc->size.height);

    if (rx < 1e-6 || ry < 1e-6 || (fabs(x1 - x2) < 1e-6 && fabs(y1 - y2) < 1e-6)) {
        orig_AddLine(self, arc->point);
        track_set(self, arc->point);
        return;
    }

    double phi = (double)arc->rotationAngle * (M_PI / 180.0);
    double cos_phi = cos(phi), sin_phi = sin(phi);
    double dx2 = (x1 - x2) * 0.5;
    double dy2 = (y1 - y2) * 0.5;
    double x1p = cos_phi * dx2 + sin_phi * dy2;
    double y1p = -sin_phi * dx2 + cos_phi * dy2;

    double rx2 = rx * rx, ry2 = ry * ry;
    double x1p2 = x1p * x1p, y1p2 = y1p * y1p;
    double lam = x1p2 / rx2 + y1p2 / ry2;
    if (lam > 1.0) {
        double s = sqrt(lam);
        rx *= s;
        ry *= s;
        rx2 = rx * rx;
        ry2 = ry * ry;
    }

    double num = rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2;
    double den = rx2 * y1p2 + ry2 * x1p2;
    double coef = (den > 1e-12 && num > 0.0) ? sqrt(num / den) : 0.0;
    int large_arc = (arc->arcSize == D2D1_ARC_SIZE_LARGE) ? 1 : 0;
    int sweep = (arc->sweepDirection == D2D1_SWEEP_DIRECTION_CLOCKWISE) ? 1 : 0;
    if (large_arc == sweep) coef = -coef;

    double cxp = coef * (rx * y1p / ry);
    double cyp = coef * (-ry * x1p / rx);
    double cx = cos_phi * cxp - sin_phi * cyp + (x1 + x2) * 0.5;
    double cy = sin_phi * cxp + cos_phi * cyp + (y1 + y2) * 0.5;

    double ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
    double vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;

    double theta1 = vec_angle(1.0, 0.0, ux, uy);
    double dtheta = vec_angle(ux, uy, vx, vy);
    if (!sweep && dtheta > 0.0) dtheta -= 2.0 * M_PI;
    else if (sweep && dtheta < 0.0) dtheta += 2.0 * M_PI;

    int segs = (int)ceil(fabs(dtheta) / (M_PI * 0.5));
    if (segs < 1) segs = 1;
    if (segs > 8) segs = 8;
    double delta = dtheta / segs;
    double alpha = (4.0 / 3.0) * tan(delta * 0.25);

    double t = theta1;
    for (int i = 0; i < segs; i++) {
        double t2 = t + delta;
        double ct1 = cos(t), st1 = sin(t);
        double ct2 = cos(t2), st2 = sin(t2);

        double ex1 = ct1 - alpha * st1;
        double ey1 = st1 + alpha * ct1;
        double ex2 = ct2 + alpha * st2;
        double ey2 = st2 - alpha * ct2;

        D2D1_BEZIER_SEGMENT b;
        b.point1.x = (FLOAT)(cx + rx * (cos_phi * ex1 - sin_phi * ey1));
        b.point1.y = (FLOAT)(cy + ry * (sin_phi * ex1 + cos_phi * ey1));
        b.point2.x = (FLOAT)(cx + rx * (cos_phi * ex2 - sin_phi * ey2));
        b.point2.y = (FLOAT)(cy + ry * (sin_phi * ex2 + cos_phi * ey2));
        if (i == segs - 1) {
            b.point3 = arc->point;
        } else {
            b.point3.x = (FLOAT)(cx + rx * (cos_phi * ct2 - sin_phi * st2));
            b.point3.y = (FLOAT)(cy + ry * (sin_phi * ct2 + cos_phi * st2));
        }
        orig_AddBezier(self, &b);
        t = t2;
    }
    track_set(self, arc->point);
}

/* ---- Polygon collector sink for ID2D1Geometry::Simplify ---- */
typedef struct {
    D2D1_POINT_2F *pts;
    int count;
    int cap;
} Poly;

typedef struct {
    Poly *polys;
    int count;
    int cap;
} PolyList;

static void poly_free(Poly *p) {
    free(p->pts);
    p->pts = NULL;
    p->count = p->cap = 0;
}

static void polylist_free(PolyList *pl) {
    for (int i = 0; i < pl->count; i++) poly_free(&pl->polys[i]);
    free(pl->polys);
    pl->polys = NULL;
    pl->count = pl->cap = 0;
}

static void poly_push(Poly *p, D2D1_POINT_2F pt) {
    if (p->count > 0) {
        D2D1_POINT_2F last = p->pts[p->count - 1];
        if (fabsf(last.x - pt.x) < 1e-4f && fabsf(last.y - pt.y) < 1e-4f) return;
    }
    if (p->count >= p->cap) {
        int ncap = p->cap ? p->cap * 2 : 16;
        D2D1_POINT_2F *npts = (D2D1_POINT_2F *)realloc(p->pts, (size_t)ncap * sizeof(D2D1_POINT_2F));
        if (!npts) return;
        p->pts = npts;
        p->cap = ncap;
    }
    p->pts[p->count++] = pt;
}

static void polylist_push(PolyList *pl, Poly p) {
    if (p.count > 1 && fabsf(p.pts[0].x - p.pts[p.count - 1].x) < 1e-4f &&
        fabsf(p.pts[0].y - p.pts[p.count - 1].y) < 1e-4f) {
        p.count--;
    }
    if (p.count < 3) {
        poly_free(&p);
        return;
    }
    if (pl->count >= pl->cap) {
        int ncap = pl->cap ? pl->cap * 2 : 4;
        Poly *np = (Poly *)realloc(pl->polys, (size_t)ncap * sizeof(Poly));
        if (!np) { poly_free(&p); return; }
        pl->polys = np;
        pl->cap = ncap;
    }
    pl->polys[pl->count++] = p;
}

typedef struct {
    ID2D1SimplifiedGeometrySink iface;
    PolyList list;
    Poly cur;
    int in_figure;
} CollectorSink;

static HRESULT STDMETHODCALLTYPE cs_QI(IUnknown *self, REFIID riid, void **out) {
    (void)riid;
    *out = self;
    return S_OK;
}
static ULONG STDMETHODCALLTYPE cs_AddRef(IUnknown *self) { (void)self; return 1; }
static ULONG STDMETHODCALLTYPE cs_Release(IUnknown *self) { (void)self; return 1; }
static void STDMETHODCALLTYPE cs_SetFillMode(ID2D1SimplifiedGeometrySink *self, D2D1_FILL_MODE m) { (void)self; (void)m; }
static void STDMETHODCALLTYPE cs_SetSegmentFlags(ID2D1SimplifiedGeometrySink *self, D2D1_PATH_SEGMENT f) { (void)self; (void)f; }

static void STDMETHODCALLTYPE cs_BeginFigure(ID2D1SimplifiedGeometrySink *iface, D2D1_POINT_2F pt, D2D1_FIGURE_BEGIN fb) {
    CollectorSink *s = (CollectorSink *)iface;
    (void)fb;
    poly_free(&s->cur);
    s->in_figure = 1;
    poly_push(&s->cur, pt);
}

static void STDMETHODCALLTYPE cs_AddLines(ID2D1SimplifiedGeometrySink *iface, const D2D1_POINT_2F *pts, UINT32 count) {
    CollectorSink *s = (CollectorSink *)iface;
    if (!s->in_figure) return;
    for (UINT32 i = 0; i < count; i++) poly_push(&s->cur, pts[i]);
}

static void STDMETHODCALLTYPE cs_AddBeziers(ID2D1SimplifiedGeometrySink *iface, const D2D1_BEZIER_SEGMENT *bz, UINT32 count) {
    CollectorSink *s = (CollectorSink *)iface;
    if (!s->in_figure) return;
    for (UINT32 i = 0; i < count; i++) {
        D2D1_POINT_2F p0 = s->cur.count > 0 ? s->cur.pts[s->cur.count - 1] : bz[i].point1;
        for (int k = 1; k <= 8; k++) {
            float t = (float)k / 8.0f;
            float u = 1.0f - t;
            D2D1_POINT_2F pt;
            pt.x = u * u * u * p0.x + 3 * u * u * t * bz[i].point1.x + 3 * u * t * t * bz[i].point2.x + t * t * t * bz[i].point3.x;
            pt.y = u * u * u * p0.y + 3 * u * u * t * bz[i].point1.y + 3 * u * t * t * bz[i].point2.y + t * t * t * bz[i].point3.y;
            poly_push(&s->cur, pt);
        }
    }
}

static void STDMETHODCALLTYPE cs_EndFigure(ID2D1SimplifiedGeometrySink *iface, D2D1_FIGURE_END fe) {
    CollectorSink *s = (CollectorSink *)iface;
    (void)fe;
    if (s->in_figure) {
        polylist_push(&s->list, s->cur);
        s->cur.pts = NULL;
        s->cur.count = s->cur.cap = 0;
        s->in_figure = 0;
    }
}

static HRESULT STDMETHODCALLTYPE cs_Close(ID2D1SimplifiedGeometrySink *self) { (void)self; return S_OK; }

static ID2D1SimplifiedGeometrySinkVtbl g_cs_vtbl = {
    { cs_QI, cs_AddRef, cs_Release },
    cs_SetFillMode, cs_SetSegmentFlags,
    cs_BeginFigure, cs_AddLines, cs_AddBeziers, cs_EndFigure, cs_Close
};

/* ---- 2D Polygon helpers for CombineWithGeometry ---- */
static void emit_poly(ID2D1SimplifiedGeometrySink *sink, const Poly *p) {
    if (!p || p->count < 3) return;
    ID2D1SimplifiedGeometrySink_BeginFigure(sink, p->pts[0], D2D1_FIGURE_BEGIN_FILLED);
    ID2D1SimplifiedGeometrySink_AddLines(sink, p->pts + 1, (UINT32)(p->count - 1));
    ID2D1SimplifiedGeometrySink_EndFigure(sink, D2D1_FIGURE_END_CLOSED);
}

static double poly_signed_area(const Poly *p) {
    double a = 0.0;
    for (int i = 0; i < p->count; i++) {
        D2D1_POINT_2F p1 = p->pts[i];
        D2D1_POINT_2F p2 = p->pts[(i + 1) % p->count];
        a += (double)p1.x * (double)p2.y - (double)p2.x * (double)p1.y;
    }
    return a * 0.5;
}

static void poly_reverse(Poly *p) {
    for (int i = 0; i < p->count / 2; i++) {
        D2D1_POINT_2F tmp = p->pts[i];
        p->pts[i] = p->pts[p->count - 1 - i];
        p->pts[p->count - 1 - i] = tmp;
    }
}

static void poly_ensure_ccw(Poly *p) {
    if (poly_signed_area(p) < 0.0) poly_reverse(p);
}

static void poly_ensure_cw(Poly *p) {
    if (poly_signed_area(p) > 0.0) poly_reverse(p);
}

static int poly_is_convex(const Poly *p) {
    if (p->count < 3) return 0;
    int sign = 0;
    for (int i = 0; i < p->count; i++) {
        D2D1_POINT_2F a = p->pts[i];
        D2D1_POINT_2F b = p->pts[(i + 1) % p->count];
        D2D1_POINT_2F c = p->pts[(i + 2) % p->count];
        double cross = (double)(b.x - a.x) * (double)(c.y - b.y) - (double)(b.y - a.y) * (double)(c.x - b.x);
        if (fabs(cross) > 1e-3) {
            int s = cross > 0.0 ? 1 : -1;
            if (sign == 0) sign = s;
            else if (sign != s) return 0;
        }
    }
    return 1;
}

static void poly_bbox(const Poly *p, float *x0, float *y0, float *x1, float *y1) {
    *x0 = *x1 = p->pts[0].x;
    *y0 = *y1 = p->pts[0].y;
    for (int i = 1; i < p->count; i++) {
        if (p->pts[i].x < *x0) *x0 = p->pts[i].x;
        if (p->pts[i].x > *x1) *x1 = p->pts[i].x;
        if (p->pts[i].y < *y0) *y0 = p->pts[i].y;
        if (p->pts[i].y > *y1) *y1 = p->pts[i].y;
    }
}

static Poly poly_clip_convex(const Poly *subject, const Poly *clip_in) {
    Poly clip = { NULL, 0, 0 };
    for (int i = 0; i < clip_in->count; i++) poly_push(&clip, clip_in->pts[i]);
    poly_ensure_ccw(&clip);

    Poly out = { NULL, 0, 0 };
    for (int i = 0; i < subject->count; i++) poly_push(&out, subject->pts[i]);

    for (int e = 0; e < clip.count && out.count >= 3; e++) {
        D2D1_POINT_2F a = clip.pts[e];
        D2D1_POINT_2F b = clip.pts[(e + 1) % clip.count];
        double ex = (double)b.x - (double)a.x;
        double ey = (double)b.y - (double)a.y;

        Poly next = { NULL, 0, 0 };
        for (int i = 0; i < out.count; i++) {
            D2D1_POINT_2F s = out.pts[i];
            D2D1_POINT_2F t = out.pts[(i + 1) % out.count];
            double ds = ex * ((double)s.y - (double)a.y) - ey * ((double)s.x - (double)a.x);
            double dt = ex * ((double)t.y - (double)a.y) - ey * ((double)t.x - (double)a.x);
            int s_in = ds >= -1e-5;
            int t_in = dt >= -1e-5;
            if (s_in && t_in) {
                poly_push(&next, t);
            } else if (s_in && !t_in) {
                double denom = ds - dt;
                if (fabs(denom) > 1e-12) {
                    double frac = ds / denom;
                    D2D1_POINT_2F inter = { (FLOAT)(s.x + frac * (t.x - s.x)), (FLOAT)(s.y + frac * (t.y - s.y)) };
                    poly_push(&next, inter);
                }
            } else if (!s_in && t_in) {
                double denom = ds - dt;
                if (fabs(denom) > 1e-12) {
                    double frac = ds / denom;
                    D2D1_POINT_2F inter = { (FLOAT)(s.x + frac * (t.x - s.x)), (FLOAT)(s.y + frac * (t.y - s.y)) };
                    poly_push(&next, inter);
                }
                poly_push(&next, t);
            }
        }
        poly_free(&out);
        out = next;
    }
    poly_free(&clip);
    if (out.count > 1 && fabsf(out.pts[0].x - out.pts[out.count - 1].x) < 1e-4f &&
        fabsf(out.pts[0].y - out.pts[out.count - 1].y) < 1e-4f) {
        out.count--;
    }
    if (out.count < 3) poly_free(&out);
    return out;
}

static Poly poly_clip_y(const Poly *src, float cy, int keep_upper) {
    Poly out = { NULL, 0, 0 };
    for (int i = 0; i < src->count; i++) {
        D2D1_POINT_2F s = src->pts[i];
        D2D1_POINT_2F t = src->pts[(i + 1) % src->count];
        double ds = keep_upper ? ((double)cy - s.y) : ((double)s.y - cy);
        double dt = keep_upper ? ((double)cy - t.y) : ((double)t.y - cy);
        int s_in = ds >= -1e-5;
        int t_in = dt >= -1e-5;
        if (s_in && t_in) {
            poly_push(&out, t);
        } else if (s_in && !t_in) {
            double denom = ds - dt;
            if (fabs(denom) > 1e-12) {
                double f = ds / denom;
                D2D1_POINT_2F inter = { (FLOAT)(s.x + f * (t.x - s.x)), cy };
                poly_push(&out, inter);
            }
        } else if (!s_in && t_in) {
            double denom = ds - dt;
            if (fabs(denom) > 1e-12) {
                double f = ds / denom;
                D2D1_POINT_2F inter = { (FLOAT)(s.x + f * (t.x - s.x)), cy };
                poly_push(&out, inter);
            }
            poly_push(&out, t);
        }
    }
    if (out.count > 1 && fabsf(out.pts[0].x - out.pts[out.count - 1].x) < 1e-4f &&
        fabsf(out.pts[0].y - out.pts[out.count - 1].y) < 1e-4f) {
        out.count--;
    }
    if (out.count < 3) poly_free(&out);
    return out;
}

static void emit_half_ring(ID2D1SimplifiedGeometrySink *sink, Poly *ah, Poly *bh, float cy) {
    if (ah->count < 3) return;
    if (bh->count < 3) {
        poly_ensure_ccw(ah);
        emit_poly(sink, ah);
        return;
    }
    poly_ensure_ccw(ah);
    poly_ensure_ccw(bh);
    int a_chord = -1;
    for (int i = 0; i < ah->count; i++) {
        D2D1_POINT_2F p1 = ah->pts[i], p2 = ah->pts[(i + 1) % ah->count];
        if (fabsf(p1.y - cy) < 1e-2f && fabsf(p2.y - cy) < 1e-2f) { a_chord = i; break; }
    }
    int b_chord = -1;
    for (int i = 0; i < bh->count; i++) {
        D2D1_POINT_2F p1 = bh->pts[i], p2 = bh->pts[(i + 1) % bh->count];
        if (fabsf(p1.y - cy) < 1e-2f && fabsf(p2.y - cy) < 1e-2f) { b_chord = i; break; }
    }
    if (a_chord < 0 || b_chord < 0) {
        emit_poly(sink, ah);
        poly_ensure_cw(bh);
        emit_poly(sink, bh);
        return;
    }
    Poly ring = { NULL, 0, 0 };
    for (int k = 0; k < ah->count; k++) {
        poly_push(&ring, ah->pts[(a_chord + 1 + k) % ah->count]);
    }
    for (int k = 0; k < bh->count; k++) {
        int idx = (b_chord - k + bh->count) % bh->count;
        poly_push(&ring, bh->pts[idx]);
    }
    if (ring.count >= 3) emit_poly(sink, &ring);
    poly_free(&ring);
}

static HRESULT STDMETHODCALLTYPE hook_CombineWithGeometry(
    ID2D1Geometry *self,
    ID2D1Geometry *inputGeometry,
    D2D1_COMBINE_MODE combineMode,
    const D2D1_MATRIX_3X2_F *inputGeometryTransform,
    FLOAT flatteningTolerance,
    ID2D1SimplifiedGeometrySink *geometrySink
) {
    if (!self || !inputGeometry || !geometrySink) return E_INVALIDARG;
    FLOAT tol = (flatteningTolerance > 0.0f) ? flatteningTolerance : 0.25f;

    CollectorSink sinkA;
    memset(&sinkA, 0, sizeof(sinkA));
    sinkA.iface.lpVtbl = &g_cs_vtbl;
    HRESULT hr = self->lpVtbl->Simplify(self, D2D1_GEOMETRY_SIMPLIFICATION_OPTION_LINES, NULL, tol, &sinkA.iface);
    if (FAILED(hr)) {
        polylist_free(&sinkA.list);
        poly_free(&sinkA.cur);
        return hr;
    }

    CollectorSink sinkB;
    memset(&sinkB, 0, sizeof(sinkB));
    sinkB.iface.lpVtbl = &g_cs_vtbl;
    hr = inputGeometry->lpVtbl->Simplify(inputGeometry, D2D1_GEOMETRY_SIMPLIFICATION_OPTION_LINES, inputGeometryTransform, tol, &sinkB.iface);
    if (FAILED(hr)) {
        polylist_free(&sinkA.list);
        poly_free(&sinkA.cur);
        polylist_free(&sinkB.list);
        poly_free(&sinkB.cur);
        return hr;
    }

    if (combineMode == D2D1_COMBINE_MODE_INTERSECT) {
        ID2D1SimplifiedGeometrySink_SetFillMode(geometrySink, D2D1_FILL_MODE_WINDING);
        for (int i = 0; i < sinkA.list.count; i++) {
            for (int j = 0; j < sinkB.list.count; j++) {
                Poly inter = poly_is_convex(&sinkB.list.polys[j])
                    ? poly_clip_convex(&sinkA.list.polys[i], &sinkB.list.polys[j])
                    : poly_clip_convex(&sinkB.list.polys[j], &sinkA.list.polys[i]);
                if (inter.count >= 3) {
                    poly_ensure_ccw(&inter);
                    emit_poly(geometrySink, &inter);
                }
                poly_free(&inter);
            }
        }
    } else if (combineMode == D2D1_COMBINE_MODE_EXCLUDE) {
        ID2D1SimplifiedGeometrySink_SetFillMode(geometrySink, D2D1_FILL_MODE_WINDING);
        for (int i = 0; i < sinkA.list.count; i++) {
            Poly *pa = &sinkA.list.polys[i];
            if (sinkB.list.count == 1) {
                Poly hole = poly_is_convex(pa)
                    ? poly_clip_convex(&sinkB.list.polys[0], pa)
                    : poly_clip_convex(pa, &sinkB.list.polys[0]);
                if (hole.count >= 3) {
                    float x0, y0, x1, y1;
                    poly_bbox(&hole, &x0, &y0, &x1, &y1);
                    float cy = 0.5f * (y0 + y1);
                    Poly a_up = poly_clip_y(pa, cy, 1);
                    Poly b_up = poly_clip_y(&hole, cy, 1);
                    Poly a_dn = poly_clip_y(pa, cy, 0);
                    Poly b_dn = poly_clip_y(&hole, cy, 0);
                    emit_half_ring(geometrySink, &a_up, &b_up, cy);
                    emit_half_ring(geometrySink, &a_dn, &b_dn, cy);
                    poly_free(&a_up);
                    poly_free(&b_up);
                    poly_free(&a_dn);
                    poly_free(&b_dn);
                    poly_free(&hole);
                    continue;
                }
                poly_free(&hole);
            }
            poly_ensure_ccw(pa);
            emit_poly(geometrySink, pa);
        }
    } else if (combineMode == D2D1_COMBINE_MODE_XOR) {
        ID2D1SimplifiedGeometrySink_SetFillMode(geometrySink, D2D1_FILL_MODE_ALTERNATE);
        for (int i = 0; i < sinkA.list.count; i++) emit_poly(geometrySink, &sinkA.list.polys[i]);
        for (int j = 0; j < sinkB.list.count; j++) emit_poly(geometrySink, &sinkB.list.polys[j]);
    } else {
        ID2D1SimplifiedGeometrySink_SetFillMode(geometrySink, D2D1_FILL_MODE_WINDING);
        for (int i = 0; i < sinkA.list.count; i++) {
            poly_ensure_ccw(&sinkA.list.polys[i]);
            emit_poly(geometrySink, &sinkA.list.polys[i]);
        }
        for (int j = 0; j < sinkB.list.count; j++) {
            poly_ensure_ccw(&sinkB.list.polys[j]);
            emit_poly(geometrySink, &sinkB.list.polys[j]);
        }
    }

    polylist_free(&sinkA.list);
    poly_free(&sinkA.cur);
    polylist_free(&sinkB.list);
    poly_free(&sinkB.cur);
    return S_OK;
}

/* ---- ID2D1DeviceContext::FillGeometry hook (expand ID2D1GeometryGroup) ---- */
static void (STDMETHODCALLTYPE *orig_DC_FillGeometry)(ID2D1RenderTarget *, ID2D1Geometry *, ID2D1Brush *, ID2D1Brush *) = NULL;

static void simplify_into_sink(ID2D1Geometry *geom, ID2D1SimplifiedGeometrySink *sink) {
    if (!geom || !sink) return;
    ID2D1GeometryGroup *sub = NULL;
    if (SUCCEEDED(IUnknown_QueryInterface((IUnknown *)geom, &MY_IID_ID2D1GeometryGroup, (void **)&sub)) && sub) {
        UINT32 cnt = ID2D1GeometryGroup_GetSourceGeometryCount(sub);
        if (cnt > 0 && cnt <= 64) {
            ID2D1Geometry *children[64];
            memset(children, 0, sizeof(children));
            ID2D1GeometryGroup_GetSourceGeometries(sub, children, cnt);
            for (UINT32 i = 0; i < cnt; i++) {
                if (children[i]) {
                    simplify_into_sink(children[i], sink);
                    ID2D1Geometry_Release(children[i]);
                }
            }
        }
        ID2D1GeometryGroup_Release(sub);
        return;
    }
    geom->lpVtbl->Simplify(geom, D2D1_GEOMETRY_SIMPLIFICATION_OPTION_CUBICS_AND_LINES, NULL, 0.25f, sink);
}

static void STDMETHODCALLTYPE hook_DC_FillGeometry(ID2D1RenderTarget *self, ID2D1Geometry *geometry, ID2D1Brush *brush, ID2D1Brush *opacityBrush) {
    if (geometry) {
        ID2D1GeometryGroup *group = NULL;
        if (SUCCEEDED(IUnknown_QueryInterface((IUnknown *)geometry, &MY_IID_ID2D1GeometryGroup, (void **)&group)) && group) {
            ID2D1Factory *factory = NULL;
            ID2D1Resource_GetFactory((ID2D1Resource *)group, &factory);
            if (factory) {
                ID2D1PathGeometry *pg = NULL;
                if (SUCCEEDED(ID2D1Factory_CreatePathGeometry(factory, &pg)) && pg) {
                    ID2D1GeometrySink *sink = NULL;
                    if (SUCCEEDED(ID2D1PathGeometry_Open(pg, &sink)) && sink) {
                        sink->lpVtbl->Base.SetFillMode((ID2D1SimplifiedGeometrySink *)sink, ID2D1GeometryGroup_GetFillMode(group));
                        simplify_into_sink((ID2D1Geometry *)group, (ID2D1SimplifiedGeometrySink *)sink);
                        ID2D1GeometrySink_Close(sink);
                        ID2D1GeometrySink_Release(sink);
                        orig_DC_FillGeometry(self, (ID2D1Geometry *)pg, brush, opacityBrush);
                    }
                    ID2D1PathGeometry_Release(pg);
                }
                ID2D1Factory_Release(factory);
            }
            ID2D1GeometryGroup_Release(group);
            return;
        }
    }
    orig_DC_FillGeometry(self, geometry, brush, opacityBrush);
}

static void install_dc_hooks(ID2D1DeviceContext *dc) {
    if (!dc || !dc->lpVtbl) return;
    if (InterlockedCompareExchange(&g_dc_hooks_installed, 1, 0) != 0) return;
    ID2D1RenderTarget *rt = (ID2D1RenderTarget *)dc;
    orig_DC_FillGeometry = rt->lpVtbl->FillGeometry;
    patch_vtbl_slot((void **)&rt->lpVtbl->FillGeometry, (void *)hook_DC_FillGeometry);
}

static HRESULT (STDMETHODCALLTYPE *orig_Device_CreateDeviceContext)(ID2D1Device *, D2D1_DEVICE_CONTEXT_OPTIONS, ID2D1DeviceContext **) = NULL;
static HRESULT STDMETHODCALLTYPE hook_Device_CreateDeviceContext(ID2D1Device *self, D2D1_DEVICE_CONTEXT_OPTIONS opts, ID2D1DeviceContext **out) {
    HRESULT hr = orig_Device_CreateDeviceContext(self, opts, out);
    if (SUCCEEDED(hr) && out && *out) install_dc_hooks(*out);
    return hr;
}

static void install_device_hooks(ID2D1Device *dev) {
    if (!dev || !dev->lpVtbl) return;
    if (InterlockedCompareExchange(&g_dev_hooks_installed, 1, 0) != 0) return;
    orig_Device_CreateDeviceContext = dev->lpVtbl->CreateDeviceContext;
    patch_vtbl_slot((void **)&dev->lpVtbl->CreateDeviceContext, (void *)hook_Device_CreateDeviceContext);
}

static HRESULT (STDMETHODCALLTYPE *orig_Factory1_CreateDevice)(ID2D1Factory1 *, IDXGIDevice *, ID2D1Device **) = NULL;
static HRESULT STDMETHODCALLTYPE hook_Factory1_CreateDevice(ID2D1Factory1 *self, IDXGIDevice *dxgiDevice, ID2D1Device **out) {
    HRESULT hr = orig_Factory1_CreateDevice(self, dxgiDevice, out);
    if (SUCCEEDED(hr) && out && *out) install_device_hooks(*out);
    return hr;
}

static void patch_geom_combine(ID2D1Geometry *g) {
    if (!g || !g->lpVtbl) return;
    patch_vtbl_slot((void **)&g->lpVtbl->CombineWithGeometry, (void *)hook_CombineWithGeometry);
}

static void install_hooks(ID2D1Factory *factory) {
    if (!factory) return;
    if (InterlockedCompareExchange(&g_hooks_installed, 1, 0) != 0) return;

    ID2D1PathGeometry *pg = NULL;
    if (SUCCEEDED(ID2D1Factory_CreatePathGeometry(factory, &pg)) && pg) {
        patch_geom_combine((ID2D1Geometry *)pg);
        ID2D1GeometrySink *sink = NULL;
        if (SUCCEEDED(ID2D1PathGeometry_Open(pg, &sink)) && sink && sink->lpVtbl) {
            orig_BeginFigure = sink->lpVtbl->Base.BeginFigure;
            orig_AddLines = sink->lpVtbl->Base.AddLines;
            orig_AddBeziers = sink->lpVtbl->Base.AddBeziers;
            orig_EndFigure = sink->lpVtbl->Base.EndFigure;
            orig_AddLine = sink->lpVtbl->AddLine;
            orig_AddBezier = sink->lpVtbl->AddBezier;
            orig_AddQuadraticBezier = sink->lpVtbl->AddQuadraticBezier;
            orig_AddQuadraticBeziers = sink->lpVtbl->AddQuadraticBeziers;

            patch_vtbl_slot((void **)&sink->lpVtbl->Base.BeginFigure, (void *)hook_BeginFigure);
            patch_vtbl_slot((void **)&sink->lpVtbl->Base.AddLines, (void *)hook_AddLines);
            patch_vtbl_slot((void **)&sink->lpVtbl->Base.AddBeziers, (void *)hook_AddBeziers);
            patch_vtbl_slot((void **)&sink->lpVtbl->Base.EndFigure, (void *)hook_EndFigure);
            patch_vtbl_slot((void **)&sink->lpVtbl->AddLine, (void *)hook_AddLine);
            patch_vtbl_slot((void **)&sink->lpVtbl->AddBezier, (void *)hook_AddBezier);
            patch_vtbl_slot((void **)&sink->lpVtbl->AddQuadraticBezier, (void *)hook_AddQuadraticBezier);
            patch_vtbl_slot((void **)&sink->lpVtbl->AddQuadraticBeziers, (void *)hook_AddQuadraticBeziers);
            patch_vtbl_slot((void **)&sink->lpVtbl->AddArc, (void *)hook_AddArc);

            ID2D1GeometrySink_Close(sink);
            ID2D1GeometrySink_Release(sink);
        }
    }

    D2D1_RECT_F rc = { 0, 0, 10, 10 };
    ID2D1RectangleGeometry *rg = NULL;
    if (SUCCEEDED(ID2D1Factory_CreateRectangleGeometry(factory, &rc, &rg)) && rg) {
        patch_geom_combine((ID2D1Geometry *)rg);
        D2D1_MATRIX_3X2_F id = { 1, 0, 0, 1, 0, 0 };
        ID2D1TransformedGeometry *tg = NULL;
        if (SUCCEEDED(ID2D1Factory_CreateTransformedGeometry(factory, (ID2D1Geometry *)rg, &id, &tg)) && tg) {
            patch_geom_combine((ID2D1Geometry *)tg);
            ID2D1TransformedGeometry_Release(tg);
        }
        ID2D1Geometry *arr[1] = { (ID2D1Geometry *)rg };
        ID2D1GeometryGroup *gg = NULL;
        if (SUCCEEDED(ID2D1Factory_CreateGeometryGroup(factory, D2D1_FILL_MODE_ALTERNATE, arr, 1, &gg)) && gg) {
            patch_geom_combine((ID2D1Geometry *)gg);
            ID2D1GeometryGroup_Release(gg);
        }
        ID2D1RectangleGeometry_Release(rg);
    }

    D2D1_ROUNDED_RECT rrc = { { 0, 0, 10, 10 }, 2, 2 };
    ID2D1RoundedRectangleGeometry *rrg = NULL;
    if (SUCCEEDED(ID2D1Factory_CreateRoundedRectangleGeometry(factory, &rrc, &rrg)) && rrg) {
        patch_geom_combine((ID2D1Geometry *)rrg);
        ID2D1RoundedRectangleGeometry_Release(rrg);
    }

    D2D1_ELLIPSE ell = { { 5, 5 }, 5, 5 };
    ID2D1EllipseGeometry *eg = NULL;
    if (SUCCEEDED(ID2D1Factory_CreateEllipseGeometry(factory, &ell, &eg)) && eg) {
        patch_geom_combine((ID2D1Geometry *)eg);
        ID2D1EllipseGeometry_Release(eg);
    }

    if (pg) ID2D1PathGeometry_Release(pg);

    ID2D1Factory1 *f1 = NULL;
    if (SUCCEEDED(IUnknown_QueryInterface((IUnknown *)factory, &MY_IID_ID2D1Factory1, (void **)&f1)) && f1 && f1->lpVtbl) {
        orig_Factory1_CreateDevice = f1->lpVtbl->CreateDevice;
        patch_vtbl_slot((void **)&f1->lpVtbl->CreateDevice, (void *)hook_Factory1_CreateDevice);
        ID2D1Factory1_Release(f1);
    }
}

typedef HRESULT (WINAPI *PFN_D2D1CreateFactory)(D2D1_FACTORY_TYPE, REFIID, const D2D1_FACTORY_OPTIONS *, void **);
typedef HRESULT (WINAPI *PFN_D2D1CreateDevice)(IDXGIDevice *, const D2D1_CREATION_PROPERTIES *, ID2D1Device **);
typedef HRESULT (WINAPI *PFN_D2D1CreateDeviceContext)(IDXGISurface *, const D2D1_CREATION_PROPERTIES *, ID2D1DeviceContext **);

HRESULT WINAPI D2D1CreateFactory(D2D1_FACTORY_TYPE type, REFIID riid, const D2D1_FACTORY_OPTIONS *opts, void **out) {
    HMODULE h = get_real_d2d1();
    if (!h) return E_FAIL;
    PFN_D2D1CreateFactory fn = (PFN_D2D1CreateFactory)GetProcAddress(h, "D2D1CreateFactory");
    if (!fn) return E_FAIL;
    HRESULT hr = fn(type, riid, opts, out);
    if (SUCCEEDED(hr) && out && *out) {
        install_hooks((ID2D1Factory *)(*out));
    }
    return hr;
}

HRESULT WINAPI D2D1CreateDevice(IDXGIDevice *dxgiDevice, const D2D1_CREATION_PROPERTIES *props, ID2D1Device **out) {
    HMODULE h = get_real_d2d1();
    if (!h) return E_FAIL;
    PFN_D2D1CreateDevice fn = (PFN_D2D1CreateDevice)GetProcAddress(h, "D2D1CreateDevice");
    if (!fn) return E_FAIL;
    HRESULT hr = fn(dxgiDevice, props, out);
    if (SUCCEEDED(hr) && out && *out) {
        ID2D1Factory *f = NULL;
        ID2D1Resource_GetFactory((ID2D1Resource *)(*out), &f);
        if (f) {
            install_hooks(f);
            ID2D1Factory_Release(f);
        }
        install_device_hooks(*out);
    }
    return hr;
}

HRESULT WINAPI D2D1CreateDeviceContext(IDXGISurface *surface, const D2D1_CREATION_PROPERTIES *props, ID2D1DeviceContext **out) {
    HMODULE h = get_real_d2d1();
    if (!h) return E_FAIL;
    PFN_D2D1CreateDeviceContext fn = (PFN_D2D1CreateDeviceContext)GetProcAddress(h, "D2D1CreateDeviceContext");
    if (!fn) return E_FAIL;
    HRESULT hr = fn(surface, props, out);
    if (SUCCEEDED(hr) && out && *out) {
        ID2D1Factory *f = NULL;
        ID2D1Resource_GetFactory((ID2D1Resource *)(*out), &f);
        if (f) {
            install_hooks(f);
            ID2D1Factory_Release(f);
        }
        install_dc_hooks(*out);
    }
    return hr;
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID reserved) {
    (void)inst;
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        InitializeCriticalSection(&g_track_cs);
        get_real_d2d1();
    }
    return TRUE;
}
