// Explicitly chosen preview rules; not teacher-approved mappings.
export const hierarchicalSource='(["Operating"]: (["Motor Control"]: pseudo(initial: i1 . (["Active"]: entry(i2: i3 . C)))) par (["Monitoring"]: pseudo(initial: i4 . ((i5 . C) alt (i6 . C)))))';
export const hierarchicalMetadata={
 preview:{hierarchy:'composite',namedGroup:'entry-state',parallel:'orthogonal',parallelNames:'region',regionCompletion:{kind:'final'},compositeCompletion:'unlabelled',rootContinuation:{kind:'simple',name:'Ready'},sequence:'continuation',behaviorBinding:'entry-state',attributeBinding:'entry-state',guardedAlt:'ordered-pair',zero:'dead-end'},
 interactions:{i1:{},i3:{trigger:'stop'},i4:{},i5:{trigger:'ok',guard:'valid'},i6:{trigger:'retry'}},behaviorText:{i2:'initialize()'}
};
