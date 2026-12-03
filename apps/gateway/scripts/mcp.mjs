// Forward the negotiated MCP protocol unchanged, including Apps/UI resources.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
export async function startBridge(url, token) {
  const remote=new StreamableHTTPClientTransport(new URL(`${url.replace(/\/$/,'')}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${token}`}}});
  const local=new StdioServerTransport();let closing=false;let queue=Promise.resolve();
  const close=async()=>{if(closing)return;closing=true;await remote.close();await local.close();};
  local.onmessage=message=>{
    queue=queue.then(()=>remote.send(message)).catch(async()=>{
      if('id' in message)await local.send({jsonrpc:'2.0',id:message.id,error:{code:-32603,message:'Demo connection ended; reconnect this MCP server.'}});
      await close();process.exitCode=1;
    });
  };
  remote.onmessage=message=>{
    if(message.result?.protocolVersion)remote.setProtocolVersion(message.result.protocolVersion);
    void local.send(message).catch(()=>{process.exitCode=1;void close();});
  };
  remote.onerror=()=>{if(!closing)console.error('Demo MCP connection failed; reconnect if the Cloud Run instance restarted.');};
  local.onerror=()=>{process.exitCode=1;void close();};
  local.onclose=()=>void close();
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void close());
  await remote.start();await local.start();
}
