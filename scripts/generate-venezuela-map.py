"""Generate a local SVG-path dataset from the pinned geoBoundaries VEN ADM1 GeoJSON.
Run with: python generate-venezuela-map.py ven-adm1.geojson public/rutas-mapa-geo.js
Source and license: docs/rutas-mapa.md (CC BY 3.0 IGO).
"""
import json, math, sys
from pathlib import Path
src,dst=map(Path,sys.argv[1:3])
data=json.loads(src.read_text())
features=data['features']
assert len(features)==25
all_points=[]
def polygons(feature):
    geom=feature['geometry']
    return geom['coordinates'] if geom['type']=='MultiPolygon' else [geom['coordinates']]
for f in features:
    for poly in polygons(f):
        for ring in poly:
            all_points.extend(ring)
cos_lat=math.cos(math.radians(7))
min_x=min(p[0]*cos_lat for p in all_points);max_x=max(p[0]*cos_lat for p in all_points)
min_y=min(p[1] for p in all_points);max_y=max(p[1] for p in all_points)
W,H=760,660
scale=min((W-24)/(max_x-min_x),(H-24)/(max_y-min_y))
ox=(W-(max_x-min_x)*scale)/2;oy=(H-(max_y-min_y)*scale)/2
def project(p):return ((p[0]*cos_lat-min_x)*scale+ox,(max_y-p[1])*scale+oy)
def distance(p,a,b):
    dx=b[0]-a[0];dy=b[1]-a[1];l=dx*dx+dy*dy
    t=max(0,min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/l)) if l else 0
    return (p[0]-a[0]-t*dx)**2+(p[1]-a[1]-t*dy)**2
def simplify(points,tol=.32):
    if len(points)<3:return points
    keep={0,len(points)-1};stack=[(0,len(points)-1)]
    while stack:
        i,j=stack.pop()
        if j<=i+1:continue
        far=max(range(i+1,j),key=lambda k:distance(points[k],points[i],points[j]))
        if distance(points[far],points[i],points[j])>tol*tol:keep.add(far);stack.extend([(i,far),(far,j)])
    return [points[i] for i in sorted(keep)]
def path_ring(ring):
    points=[project(p) for p in ring]
    reduced=simplify(points)
    if len(reduced)<4:reduced=points
    coords=[]
    for p in reduced:
        q=(round(p[0],1),round(p[1],1))
        if not coords or q!=coords[-1]:coords.append(q)
    if len(set(coords))<3:return ''
    def xy(p):return f'{p[0]:g},{p[1]:g}'
    return 'M'+'L'.join(map(xy,coords))+'Z'
result=[]
for feature in features:
    name=feature['properties']['shapeName']
    paths=''.join(path_ring(r) for poly in polygons(feature) for r in poly)
    assert paths and name
    result.append({'name':name,'path':paths,'filterable':name!='Dependencias Federales'})
assert len({r['name'] for r in result if r['filterable']})==24
dst.write_text('/* Generated from geoBoundaries VEN ADM1 (2020); see docs/rutas-mapa.md. */\nwindow.CatayRutaGeo = '+json.dumps({'viewBox':'0 0 760 660','regions':result},ensure_ascii=False,separators=(',',':'))+';\n',encoding='utf8')
