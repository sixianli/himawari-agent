#include <stdio.h>
#include <stdlib.h>
#include <time.h>
static double mono(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec+t.tv_nsec/1e9;}
static double cpu(void){struct timespec t;clock_gettime(CLOCK_PROCESS_CPUTIME_ID,&t);return t.tv_sec+t.tv_nsec/1e9;}
int main(void){
  double w0=mono(),c0=cpu();
  volatile unsigned long x=0;
  while(cpu()-c0<0.2){for(int i=0;i<10000;i++)x+=i;}
  double wall=mono()-w0;
  size_t n=128u<<20;
  double m0=mono();
  char*b=malloc(n);
  if(b){for(size_t i=0;i<n;i+=16384)b[i]=1;}
  double mem=mono()-m0;
  printf("canary_cpu200ms_wall=%.2f canary_touch128m=%.2f",wall,mem);
  return 0;
}
