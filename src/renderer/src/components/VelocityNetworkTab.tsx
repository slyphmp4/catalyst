import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Link2, Unlink, Plus, Star, Server, ArrowDown, MoreHorizontal } from "lucide-react"
import { useServerStore } from "@/stores/serverStore"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { canAutoLinkBackend, type NetworkAction } from "@shared/velocity-network"
import type { ServerRecord } from "@shared/types"

const stopped=(server:ServerRecord)=>server.status==="Offline"||server.status==="Idle"
function Status({server}:{server:ServerRecord}){
  return <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><span className={"h-1.5 w-1.5 rounded-full "+(server.status==="Online"?"bg-emerald-500":stopped(server)?"bg-muted-foreground/50":"bg-amber-400")}/>{server.status==="Idle"?"Offline":server.status}</span>
}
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
      else setNotice(action.type==="attach"?"Server linked.":action.type==="detach"?"Server disconnected.":"Default server updated.")
      await refresh()
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setBusy(false)}
  }
  const create=()=>navigate("/servers?create=true&proxy="+encodeURIComponent(proxyId))
  return <section className="space-y-5 pb-10">
    <div className="flex items-center justify-between gap-4"><div><h2 className="text-lg font-semibold">Network</h2><p className="text-xs text-muted-foreground mt-1">Manage servers behind this proxy.</p></div><Button size="sm" variant="outline" onClick={create}><Plus className="h-4 w-4 mr-1"/>Create server</Button></div>
    {error&&<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {notice&&<p role="status" className="text-xs text-primary">{notice}</p>}
    <div className="rounded-xl border border-border bg-card/40 overflow-hidden">
      {proxy&&<div className="flex items-center justify-between px-4 py-3 bg-muted/25"><div className="flex items-center gap-2"><Link2 className="h-4 w-4 text-primary"/><span className="text-sm font-medium">{proxy.name}</span><span className="text-xs text-muted-foreground">Velocity</span></div><Status server={proxy}/></div>}
      {linked.length>0?<><div className="flex items-center gap-2 px-4 pt-3 pb-2 text-xs text-muted-foreground"><ArrowDown className="h-3.5 w-3.5"/>{linked.length} linked · {linked.filter(s=>s.status==="Online"&&proxy?.status==="Online").length} both online</div>{linked.map(s=>{
        const ready=proxy?.status==="Online"&&s.status==="Online"
        const canChange=!busy&&!!proxy&&stopped(proxy)&&stopped(s)
        return <div key={s.id} className="flex items-center gap-3 border-t border-border px-4 py-3">
          <Server className="h-4 w-4 shrink-0 text-muted-foreground"/>
          <div className="min-w-0 flex-1"><button className="flex items-center gap-2 text-sm font-medium hover:underline" onClick={()=>navigate("/servers/"+s.id)}>{s.name}{s.proxyLink?.primary&&<Badge variant="secondary" className="font-normal">Default</Badge>}</button><p className="text-xs text-muted-foreground mt-0.5">{s.framework} · {s.proxyLink?.alias} · :{s.proxyLink?.port}</p></div>
          <div className="flex flex-col items-end gap-0.5"><Status server={s}/><span className={"text-[11px] "+(ready?"text-emerald-500":"text-muted-foreground")} title={ready?"Both processes are online. Player login has not been tested.":"Route saved; one or both processes are offline."}>{ready?"Ready":"Linked"}</span></div>
          <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon" variant="ghost" disabled={!canChange} aria-label={"Manage "+s.name} title={!canChange?"Stop both servers to change the link":"Manage connection"}><MoreHorizontal className="h-4 w-4"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{!s.proxyLink?.primary&&<DropdownMenuItem onClick={()=>void run({type:"primary",backendId:s.id})}><Star className="h-4 w-4 mr-2"/>Make default</DropdownMenuItem>}<DropdownMenuItem onClick={()=>void run({type:"detach",backendId:s.id})}><Unlink className="h-4 w-4 mr-2"/>Disconnect</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        </div>
      })}</>:<div className="border-t border-border py-9 px-4 text-center text-sm text-muted-foreground">{games.length?"No servers linked yet.":"No game servers yet. Create one to connect it."}</div>}
    </div>
    {available.length>0&&<div className="rounded-xl border border-border bg-card/40 overflow-hidden"><h3 className="px-4 py-3 text-sm font-medium">Available servers</h3>{available.map(s=>{
      const compatible=canAutoLinkBackend(s.framework,s.version)
      return <div key={s.id} className="flex items-center gap-3 border-t border-border px-4 py-3"><Server className="h-4 w-4 text-muted-foreground"/><div className="flex-1 min-w-0"><p className="text-sm font-medium">{s.name}</p><p className="text-xs text-muted-foreground">{s.framework} {s.version}{!compatible?" · Forwarding adapter required":""}</p></div><Status server={s}/><Button size="sm" variant="outline" disabled={busy||!compatible||!proxy||!stopped(proxy)||!stopped(s)} onClick={()=>void run({type:"attach",backendId:s.id})}>Connect</Button></div>
    })}</div>}
    {games.length>0&&<p className="text-xs text-muted-foreground">Stop the proxy and selected server to change a connection. Players join the default server through the proxy.</p>}
  </section>
}
