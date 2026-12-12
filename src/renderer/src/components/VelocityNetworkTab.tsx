import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Link2, Unlink, Network, Plus, Star, Server } from "lucide-react"
import { useServerStore } from "@/stores/serverStore"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { canAutoLinkBackend, type NetworkAction } from "@shared/velocity-network"
import type { ServerRecord } from "@shared/types"

const stopped=(server:ServerRecord)=>server.status==="Offline"||server.status==="Idle"
export function VelocityNetworkTab({proxyId}:{proxyId:string}) {
  const navigate=useNavigate()
  const servers=useServerStore(s=>s.servers)
  const refresh=useServerStore(s=>s.refresh)
  const proxy=servers.find(s=>s.id===proxyId)
  const games=servers.filter(s=>s.framework!=="Velocity")
  const linked=games.filter(s=>s.proxyLink?.proxyId===proxyId).sort((a,b)=>Number(b.proxyLink?.primary)-Number(a.proxyLink?.primary))
  const available=games.filter(s=>!s.proxyLink)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState<string|null>(null)
  const [notice,setNotice]=useState<string|null>(null)
  const run=async(action:NetworkAction)=>{
    setBusy(true);setError(null);setNotice(null)
    try{
      const result=await window.context.changeVelocityNetwork(proxyId,action)
      if(!result.success)setError(result.error??"Network operation failed")
      else setNotice(action.type==="attach"?"Server connected. Start both the proxy and backend to join.":action.type==="detach"?"Server disconnected; standalone settings restored.":"Default connection updated.")
      await refresh()
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setBusy(false)}
  }
  const create=()=>navigate("/servers?create=true&proxy="+encodeURIComponent(proxyId))
  return <section className="space-y-5 pb-10">
    <div className="flex items-start justify-between gap-4">
      <div><h2 className="flex items-center gap-2 text-lg font-semibold"><Network className="h-5 w-5"/> Network</h2><p className="text-xs text-muted-foreground mt-1">Route players through Velocity to your local game servers. The default destination is tried first.</p></div>
      <Button size="sm" variant="outline" onClick={create}><Plus className="h-4 w-4 mr-1"/>Create server</Button>
    </div>
    {proxy&&!stopped(proxy)&&<Alert><AlertDescription>Stop Velocity and the server you want to modify before changing connections.</AlertDescription></Alert>}
    {error&&<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {notice&&<Alert><AlertDescription>{notice}</AlertDescription></Alert>}
    <div className="rounded-xl border border-border bg-card/40 p-5 space-y-3">
      <div className="flex items-center justify-between"><div className="flex items-center gap-2"><Link2 className="h-4 w-4 text-primary"/><h3 className="font-medium">Connected servers</h3></div><Badge variant="outline">{linked.length}</Badge></div>
      {!linked.length?<div className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">No connected servers. {games.length?"Choose a game server below.":"Create at least one game server to build your network."}</div>:linked.map(s=><div key={s.id} className="flex items-center justify-between gap-3 border-t border-border pt-3">
        <div className="min-w-0"><button className="flex items-center gap-2 text-sm font-medium hover:underline" onClick={()=>navigate("/servers/"+s.id)}><Server className="h-4 w-4"/>{s.name}{s.proxyLink?.primary&&<Badge variant="secondary">Default</Badge>}</button><p className="text-xs text-muted-foreground mt-1">{s.framework} · {s.status} · {s.proxyLink?.alias} · 127.0.0.1:{s.proxyLink?.port}</p></div>
        <div className="flex items-center gap-2">{!s.proxyLink?.primary&&<Button size="sm" variant="outline" disabled={busy||!proxy||!stopped(proxy)||!stopped(s)} onClick={()=>void run({type:"primary",backendId:s.id})}><Star className="h-3.5 w-3.5 mr-1"/>Default</Button>}<Button size="sm" variant="outline" disabled={busy||!proxy||!stopped(proxy)||!stopped(s)} onClick={()=>void run({type:"detach",backendId:s.id})}><Unlink className="h-3.5 w-3.5 mr-1"/>Disconnect</Button></div>
      </div>)}
    </div>
    {games.length>0&&<div className="rounded-xl border border-border bg-card/40 p-5 space-y-3">
      <h3 className="font-medium">Available servers</h3>
      {!available.length?<p className="text-xs text-muted-foreground">All existing game servers belong to a proxy network.</p>:available.map(s=>{
        const compatible=canAutoLinkBackend(s.framework,s.version)
        return <div key={s.id} className="flex items-center justify-between gap-3 border-t border-border pt-3"><div className="min-w-0"><p className="text-sm font-medium">{s.name}</p><p className="text-xs text-muted-foreground">{s.framework} {s.version} · {s.status}{!compatible?" · Forwarding adapter required":""}</p></div><Button size="sm" disabled={busy||!compatible||!proxy||!stopped(proxy)||!stopped(s)} onClick={()=>void run({type:"attach",backendId:s.id})}><Link2 className="h-3.5 w-3.5 mr-1"/>Connect</Button></div>
      })}
    </div>}
    <p className="text-xs text-muted-foreground">Managed backends bind to loopback with modern forwarding. Their original standalone settings are restored on disconnect. The first server is your lobby; authentication or limbo plugins can override routing.</p>
  </section>
}
