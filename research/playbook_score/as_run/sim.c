// one trade per event. bars: t,o,h,l,c (bid). ev: m (index of last minute of the signal candle), d, entry close, stop. spread sp as share of price.
// stop scale ss (distance x ss), targets K[]; out[j]= result in R after spread, ex[j]= exit time. stop first when both in one minute; gaps fill at the open
#include <math.h>
void sim(long nb,const double*b,long ne,const double*m,const double*d,const double*c,const double*s,double sp,double ss,long nk,const double*K,double maxmin,double*out,double*ex,double*cost){
 for(long q=0;q<ne;q++){ long i=(long)m[q]; int D=d[q]>0?1:-1; double SP=sp*c[q], st=c[q]-(c[q]-s[q])*ss, e=D>0?c[q]+SP:c[q], R=D*(e-st); cost[q]=SP/R; long left=nk; double T[16]; for(long k=0;k<nk;k++){ out[q*nk+k]=NAN; T[k]=e+D*K[k]*R; }
  double tend=b[i*5]+60+maxmin*60; for(long j=i+1;j<nb&&left>0;j++){ const double*x=b+j*5; double o=x[1],h=x[2],l=x[3];
   if(D<0){ o+=SP;h+=SP;l+=SP; }
   int hit=D>0?l<=st:h>=st; if(hit){ double px=D>0?(o<st?o:st):(o>st?o:st); double r=D*(px-e)/R; for(long k=0;k<nk;k++) if(isnan(out[q*nk+k])){ out[q*nk+k]=r; ex[q*nk+k]=x[0]; } left=0; break; }
   for(long k=0;k<nk;k++) if(isnan(out[q*nk+k])&&(D>0?h>=T[k]:l<=T[k])){ out[q*nk+k]=K[k]; ex[q*nk+k]=x[0]; left--; }
   if(x[0]>=tend){ double px=x[4]+(D<0?SP:0), r=D*(px-e)/R; for(long k=0;k<nk;k++) if(isnan(out[q*nk+k])){ out[q*nk+k]=r; ex[q*nk+k]=x[0]; } left=0; } } } }
