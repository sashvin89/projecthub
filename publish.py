import json
live=json.load(open("projects.json"));queue=json.load(open("queue.json"))
names={p["name"].lower() for p in live}
while queue:
    p=queue.pop(0)
    if p["name"].lower() not in names:
        live.append(p);print("Added",p["name"]);break
json.dump(live,open("projects.json","w"),indent=1);json.dump(queue,open("queue.json","w"),indent=1)
