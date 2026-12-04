import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpRunPodClient, normalizeRunPodPod } from '../../src/worker/clients/runpod.js';

test('trial create carries immutable image and approved disk with no public ports', async () => {
  const image = `ghcr.io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@sha256:${'b'.repeat(64)}`;
  let body: Record<string, unknown> = {};
  const client = new HttpRunPodClient({apiKey:'fixture', fetchImpl:async (_input, init) => {
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({id:'pod-fixture',name:'fixture',status:'CREATED',image,disk:60,
      gpu:{id:'NVIDIA RTX PRO 6000 Blackwell Server Edition',count:1},cloud:'SECURE',dataCenterId:'dc',cost:2.69,ports:[],mounts:{network:[{volumeId:'volume',path:'/workspace'}]}}));
  }});
  const pod = await client.createPod({name:'fixture',templateId:'template',gpuTypeId:'NVIDIA RTX PRO 6000 Blackwell Server Edition',
    gpuCount:1,cloud:'SECURE',datacenterId:'dc',networkVolumeId:'volume',image,disk:60,ports:[],env:{}});
  assert.equal(body.image,image); assert.equal(body.disk,60); assert.equal(body.templateId,undefined); assert.equal(body.args,''); assert.equal(body.globalNetworking,false); assert.deepEqual(body.ports,[]);
  assert.equal(pod.image,image); assert.equal(pod.disk,60); assert.equal(pod.gpuCount,1);
  assert.equal(pod.datacenterId,'dc'); assert.deepEqual(pod.networkMounts,[{volumeId:'volume',path:'/workspace'}]); assert.deepEqual(pod.ports,[]); assert.equal(pod.costPerHr,2.69);
});


test('scope requires explicit image command, disabled global networking and no extra mounts', () => {
  const raw = {args:'', entrypoint:[], cmd:[], globalNetworking:{enabled:false}, mounts:{network:[{volumeId:'v',path:'/workspace'}]}};
  assert.equal(normalizeRunPodPod(raw).safeCommandAndNetwork, true);
  for (const bad of [{...raw,args:'evil'}, {...raw,entrypoint:['sh']}, {...raw,globalNetworking:{enabled:true}},
    {...raw,mounts:{...raw.mounts,global:[{volumeId:'x',path:'/x'}]}}, {...raw,cmd:undefined}]) {
    assert.equal(normalizeRunPodPod(bad).safeCommandAndNetwork, false);
  }
});

test('prepaid balance fails closed on unknown or postpaid billing', async () => {
  for (const [value, valid] of [[{billingMode:'PREPAID',balanceAmount:5},true], [{billingMode:'POSTPAID',balanceAmount:5},false], [{billingMode:'PREPAID'},false]] as const) {
    const client = new HttpRunPodClient({apiKey:'fixture',fetchImpl:async () => new Response(JSON.stringify(value))});
    if (valid) assert.equal(await client.getPrepaidBalance(),5);
    else await assert.rejects(client.getPrepaidBalance());
  }
});
