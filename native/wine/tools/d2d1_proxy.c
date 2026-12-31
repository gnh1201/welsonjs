/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
 * https://github.com/gnh1201/welsonjs
 *
 * d2d1.dll proxy shim for Wine 12.0-rc3 + native Windows Server LTSC 2025 mshtml.dll.
 *
 * Wine 12.0-rc3 natively implements ID2D1GeometrySink::AddArc (d2d_arc_to_bezier)
 * and ID2D1GeometryGroup fill_mode / FillGeometry (d2d_geometry_group_init), so
 * those Wine 10.0 workarounds are no longer needed.
 *
 * Wine 12.0-rc3's builtin d2d1.dll still returns E_NOTIMPL from
 * ID2D1Geometry::CombineWithGeometry for all geometry types, breaking
 * IE9/Trident rounded-rect clipping (INTERSECT) and exclusions (EXCLUDE/UNION/XOR).
 *
 * This proxy forwards exports to d2d1_wine.dll (a copy of Wine's d2d1.dll) and
 * patches the CombineWithGeometry COM vtable slot in-place via public factory
 * APIs so all Wine geometry objects remain native Wine instances.
 */

#define COBJMACROS
#define CINTERFACE
#include <windows.h>
#include <d2d1.h>
#include <d2d1_1.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

static HMODULE g_real_d2d1 = NULL;
static LONG g_hooks_installed = 0;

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
        ID2D1PathGeometry_Release(pg);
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
    }
    return hr;
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID reserved) {
    (void)inst;
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        get_real_d2d1();
    }
    return TRUE;
}
