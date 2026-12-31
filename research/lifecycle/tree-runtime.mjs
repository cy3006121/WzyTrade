// Only sealed numeric tree nodes are executable. No pickle, imports or
// arbitrary expressions. The prospective T3 control cannot be promoted.
export function treeScore(model,vector){
  if(vector.length!==18||!vector.every(v=>Number.isFinite(v)&&Math.abs(v)<=1)||
    !Number.isFinite(model.base)||model.trees.length!==48)throw Error('Invalid tree input');
  let value=model.base;
  for(const nodes of model.trees){
    let i=0;
    for(let depth=0;;depth++){
      const node=nodes[i];
      if(depth>3||!node||!node.every(Number.isFinite))throw Error('Invalid tree');
      if(node.length===1){value+=node[0];break}
      const [f,threshold,left,right]=node;
      if(node.length!==4||!Number.isInteger(f)||f<0||f>=18)throw Error('Invalid branch');
      i=vector[f]<=threshold?left:right;
    }
  }
  if(!Number.isFinite(value))throw Error('Invalid score');
  return value;
}
