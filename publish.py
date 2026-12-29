import json,os,re
live=json.load(open("projects.json"));queue=json.load(open("queue.json"));lib=json.load(open("library.json"))
clean=lambda s:" ".join(re.findall(r"[a-z0-9]+",s.lower()))
request=clean(re.sub(r"(?i)^\s*request:","",os.environ.get("REQUEST","")))
names={clean(p["name"]) for p in live+lib}
def asked(p): return f" {clean(p['name'])} " in f" {request} "
reply=""
if os.environ.get("REQUEST") is not None:
    pick=next((p for p in queue if asked(p)),None)
    if pick: reply=f"Added {pick['name']}. It will appear on the site in a few minutes."
    elif any(asked(p) for p in live+lib): reply="That project is already on the site."
    else: reply="That project is not ready yet. Available to request: "+", ".join(p["name"] for p in queue)
else:
    pick=next((p for p in queue if clean(p["name"]) not in names),None)
if pick:
    queue.remove(pick)
    if clean(pick["name"]) not in names: live.append(pick)
    json.dump(live,open("projects.json","w"),indent=1);json.dump(queue,open("queue.json","w"),indent=1)
if reply: open("reply.txt","w").write(reply)
