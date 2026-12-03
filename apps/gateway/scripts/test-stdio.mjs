import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {fileURLToPath}from'node:url';
const client=new Client({name:'stdio-deployment-test',version:'1.0.0'},{capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}}});
try {
 await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./client.mjs',import.meta.url)),'mcp']}));
 const tools=await client.listTools();
 if(!tools.tools.some(t=>t.name==='crm__pipeline_get_workspace'))throw new Error('Missing CRM tool');
 const result=await client.callTool({name:'crm__pipeline_get_workspace',arguments:{}});
 if(result.isError)throw new Error('Tool call failed');
 const resource=await client.readResource({uri:'ui://crm/crm@1.0.0'});
 if(!resource.contents.length)throw new Error('Resource missing');
 console.log('Stdio MCP bridge: tool calls and negotiated GenUI resource reads passed.');
}finally{await client.close();}
