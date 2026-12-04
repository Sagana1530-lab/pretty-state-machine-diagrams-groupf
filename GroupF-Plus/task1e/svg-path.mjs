// Validate SVG path syntax before rendering. No path routing or topology inference.
const count={M:2,L:2,H:1,V:1,C:6,S:4,Q:4,T:2,A:7,Z:0};
export function validatePath(d){
 if(typeof d!=='string'||!d.trim())throw Error('empty path');
 const tokens=[];let i=0;while(i<d.length){const m=/^(?:[\s,]+|[MmLlHhVvCcSsQqTtAaZz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(d.slice(i));if(!m)throw Error(`invalid path token at ${i+1}`);if(!/^[\s,]+$/.test(m[0]))tokens.push(m[0]);i+=m[0].length;}
 if(!/^[Mm]$/.test(tokens[0]??''))throw Error('path must start with M');
 const command=x=>typeof x==='string'&&/^[A-Za-z]$/.test(x);let k=0,c,segments=0;
 while(k<tokens.length){if(command(tokens[k])){c=tokens[k++];if(c.toUpperCase()==='Z'){segments++;c=undefined;continue;}}if(!c)throw Error('expected path command');const u=c.toUpperCase(),n=count[u];if(!n||k+n>tokens.length||tokens.slice(k,k+n).some(x=>command(x)||!Number.isFinite(Number(x))))throw Error(`incomplete ${c} path segment`);if(u==='A'){const a=tokens.slice(k,k+n);if(+a[0]<0||+a[1]<0||!['0','1'].includes(a[3])||!['0','1'].includes(a[4]))throw Error('invalid arc radii/flags');}k+=n;segments++;if(u==='M')c=c==='M'?'L':'l';}
 if(segments<2)throw Error('path has no drawing segment');return true;
}
