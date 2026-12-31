"""CPU regression cases for the removal surface planner."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PIL import Image, ImageDraw
from services.ai.features.object_removal.structure import resolve_surface, plan_structure, repair_structure

source = Image.new("RGB", (320,220), "white")
mask = Image.new("L", source.size)
mask.paste(255,(20,100,270,103))
assert resolve_surface(source,mask,"auto") == "fine"
assert resolve_surface(source,mask,"fabric") == "fabric"
mask = Image.new("L",source.size)
mask.paste(255,(130,60,182,160))
assert resolve_surface(source,mask,"auto") == "scene"
draw = ImageDraw.Draw(source)
for y in (80,110,140):
    draw.line((10,y,310,y),fill=(125,125,125),width=4)
source.paste("red",mask=mask,box=(0,0,*source.size))
assert resolve_surface(source,mask,"auto") == "geometry"
protected = Image.new("L",source.size)
protected.paste(255,(140,65,146,70))
reduced, locked, plan, _ = plan_structure(source,mask,protected,{"surface":"geometry"},"background")
assert plan[2]["bridges"] > 0
assert locked.getpixel((141,66)) and not reduced.getpixel((141,66))
result, report = repair_structure(source,source.copy(),reduced,plan)
assert result.getpixel((141,66)) == source.getpixel((141,66))
assert resolve_surface(source,mask,"unknown") == "default"
print("OK: fine mask, scene, geometry, explicit override and protected island.")
