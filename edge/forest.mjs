import model from './model.mjs'
// Match sklearn IsolationForest.decision_function for the exported forest.
export function margin(features) {
  let depth=0
  for(const tree of model.trees){
    let node=tree[0]
    while(Array.isArray(node)){
      const [feature,threshold,left,right]=node
      node=tree[Math.fround(features[feature])<=threshold?left:right]
      depth++
    }
    depth+=node
  }
  return -(2**(-depth/model.divisor))-model.offset
}
