R"FM(
#ifdef STAGE_TREE
// batch.y is the first node record, z the exact-light count, w the
// permutation array. Each node has (centre, squared radius) followed by
// (local power, distant power, first ID, signed population).
uint treeLamp(uint offset) {
    return uint(d[batch.w+(offset>>2u)][offset&3u]);
}
float treeImportance(float4 bound,float4 power,float3 p,float3 n) {
    float3 delta=bound.xyz-p;
    float inv=rsqrt(.01f+dot(delta,delta)+.25f*bound.w);
    float cosine=saturate((dot(n,delta)+sqrt(bound.w))*inv);
    return power.y+power.x*(.05f+.95f*cosine)*inv*inv;
}
struct Leaf {
    uint first, size;
    float inverse;
};
Leaf sampleLeaf(uint root,float3 p,float3 n,float xi) {
    // One branch of the mixture samples a uniformly chosen lamp's
    // leaf. Keep its marginal density even when the other branch wins.
    bool uniformPick=xi<.125f;
    xi=uniformPick?xi*8.f:(xi-.125f)*(8.f/7.f);
    xi=min(xi,.99999994f);
    uint node=root;
    float4 info=d[batch.y+2u*node+1u];
    float lights=abs(info.w), pdf=1.f;
    // When a primary stratum fits in eight draws, integrate its two
    // sibling leaves together. Avoid sampling a leaf for a tiny saving.
    if(root>=16u && lights<=8.f) {
        Leaf pair={uint(info.z),uint(lights),1.f};
        return pair;
    }
    // Roots 8..127, maximum node ID 511. No recursion or stack.
    [loop] for(uint depth=0u;depth<5u;depth++) {
        if(info.w>0.f) break;
        uint left=batch.y+4u*node;
        float4 a=d[left+1u], b=d[left+3u];
        float x=treeImportance(d[left],a,p,n);
        float y=treeImportance(d[left+2u],b,p,n);
        float ratio=abs(a.w/info.w);
        float prob=x+y>0.f?x/(x+y):ratio;
        float split=uniformPick?ratio:prob;
        bool first=xi<split;
        float q=first?split:1.f-split;
        xi=min(.99999994f,(first?xi:xi-split)/max(q,1.e-30f));
        pdf*=first?prob:1.f-prob;
        node=2u*node+(first?0u:1u);
        info=first?a:b;
    }
    // The host stores signed subtree populations. Bound work even if
    // a malformed leaf ever reaches this code.
    if(info.w<1.f || info.w>4.f) {
        Leaf empty={0u,0u,0.f};
        return empty;
    }
    float probability=.875f*pdf+.125f*info.w/lights;
    Leaf leaf={uint(info.z),uint(info.w),1.f/probability};
    return leaf;
}
#endif
)FM"
