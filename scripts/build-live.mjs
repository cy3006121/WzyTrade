// Node 24 build step only. The resulting module has no network, Node, native
// or package dependencies, so the same artifact can run at the edge.
import {build} from 'esbuild';

await build({
  entryPoints:['research/horizons/live.mjs'],
  outfile:process.argv[2]??'scratchpad/live.mjs',
  format:'esm',platform:'neutral',target:'es2022',bundle:true,
  charset:'utf8',minify:true,
});
