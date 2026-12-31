import numpy as np,wave
sr=48000;T=38.5;N=int(sr*T);o=np.zeros(N);rng=np.random.default_rng(1)
def add(x,t,g):
    i=int(t*sr);x=x[:max(0,N-i)];o[i:i+len(x)]+=x*g
def pl(f,d=.5):
    t=np.arange(int(sr*d))/sr;return (np.sin(2*np.pi*f*t)+.35*np.sin(2*np.pi*4*f*t)*np.exp(-t*25))*np.exp(-t*8)*np.minimum(1,t*400)
def kick():
    t=np.arange(int(sr*.25))/sr;return np.sin(2*np.pi*(48*t+5*(1-np.exp(-t*30))))*np.exp(-t*14)
def sh():
    t=np.arange(int(sr*.06))/sr;return np.diff(rng.normal(size=len(t)+1))*np.exp(-t*70)
def pop(f=600):
    t=np.arange(int(sr*.12))/sr;return np.sin(2*np.pi*(f*t+f*3*t*t))*np.exp(-t*30)*np.minimum(1,t*800)
def drop():
    t=np.arange(int(sr*.4))/sr;return np.sin(2*np.pi*(700*t-700*t*t))*np.exp(-t*7)
def wh():
    n=int(sr*.55);x=np.convolve(rng.normal(size=n),np.ones(24)/24,'same');return x*np.sin(np.pi*np.arange(n)/n)**2
b=60/104;m=lambda n:440*2**((n-69)/12)
ch=[[57,60,64,67],[53,57,60,64],[48,55,60,64],[55,59,62,67]];pat=[0,2,1,3,2,1,3,2]
for k in range(int((T-1.5)/(b/2))):
    t=k*b/2;c=ch[(k//8)%4];add(pl(m(c[pat[k%8]]+12)),t,.13)
    if k%8==0:add(pl(m(c[0]-12),1.2),t,.3)
    if k%4==0:add(kick(),t,.4)
    if k%2:add(sh(),t,.035)
add(pl(m(69),1.5),T-1.4,.25);add(pl(m(76),1.5),T-1.4,.18)
off=[0,4.6,15.2,23.8,30]
for x in off[1:]:add(wh(),x,.6)
add(drop(),1.6,.3)
for i in range(10):add(pop(420+i*45),off[1]+.8+i*.17,.28)
for i in range(5):add(drop(),off[1]+5.9+i*.26,.2)
for t in(1,3.5,6.6):add(pop(),off[2]+t,.3)
for t in(.9,1.4,1.7,2.9):add(pop(500+t*100),off[3]+t,.35)
add(drop(),off[4]+1.6,.3);add(pop(),off[4]+1,.3);add(pop(800),off[4]+3,.35)
o*=np.minimum(1,(T-np.arange(N)/sr)/.5);o=np.tanh(o*1.1);o*=.8/abs(o).max()
w=wave.open('a.wav','wb');w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr);w.writeframes((o*32767).astype('<i2').tobytes())
