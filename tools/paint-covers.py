import numpy as np, cv2
W,H=2400,960; S=2
def hexc(h): return np.array([int(h[i:i+2],16) for i in(1,3,5)],np.float32)
def grad(stops):
    ys=np.linspace(0,1,H); p=[a for a,_ in stops]; c=np.array([hexc(b) for _,b in stops])
    g=np.stack([np.interp(ys,p,c[:,k]) for k in range(3)],1); return np.repeat(g[:,None],W,1).astype(np.float32)
def n1(rng,oct0=3,octs=7,pers=.5,w=W):
    x=np.arange(w); o=np.zeros(w); a=1; f=oct0
    for _ in range(octs):
        k=rng.random(f+4); t=x/w*f; i=t.astype(int); u=t-i; u=u*u*(3-2*u); o+=a*(k[i]*(1-u)+k[i+1]*u); a*=pers; f*=2
    o-=o.min(); return o/o.max()
def n2(rng,fx,fy,octs=6,pers=.55):
    o=np.zeros((H,W),np.float32); a=1
    for _ in range(octs):
        o+=a*cv2.resize(rng.random((min(fy,H)+2,min(fx,W)+2)).astype(np.float32),(W,H),interpolation=cv2.INTER_CUBIC); a*=pers; fx*=2; fy*=2
    o-=o.min(); return o/o.max()
Y=np.arange(H)[:,None].astype(np.float32); X=np.arange(W)[None].astype(np.float32)
def glow(im,cx,cy,r,col,a,p=2.):
    d=np.sqrt((X-cx)**2+(Y-cy)**2)/r; m=np.exp(-(d**p))*a; return im+(hexc(col)-im)*m[...,None]
def screen(im,cx,cy,r,col,a):
    d=np.sqrt((X-cx)**2+(Y-cy)**2)/r; m=(np.exp(-d*d)*a)[...,None]; return 255-(255-im)*(1-m*hexc(col)/255)
def layer(im,ridge,top,bot,depth=260,soft=1.2,tex=None):
    """一層山：上緣是稜線色，往下淡成霧色"""
    m=np.clip((Y-ridge[None])/soft+.5,0,1)[...,None]; t=np.clip((Y-ridge[None])/depth,0,1)[...,None]
    c=hexc(top)*(1-t)+hexc(bot)*t
    if tex is not None: c=c*(1+tex[...,None]*(1-t*.7))
    return im*(1-m)+c*m
def forest(rng,base,n,hmin,hmax,wr=.34,rough=3):
    r=base.copy()
    for _ in range(n):
        x=rng.integers(0,W); h=rng.uniform(hmin,hmax); w=int(h*wr*rng.uniform(.8,1.25))+2; a=max(0,x-w); b=min(W,x+w); xs=np.arange(a,b)
        prof=h*(1-np.abs(xs-x)/w)**.9+rng.normal(0,rough,b-a)*.4; r[a:b]=np.minimum(r[a:b],base[x]+6-prof)
    return r
def grain(im,rng,a=2.1):
    g=rng.normal(0,1,(H,W)).astype(np.float32); g=cv2.GaussianBlur(g,(0,0),1.1); g/=g.std(); return im+g[...,None]*a
def canopy(im,rng,cx,cy,rx,ry,cols,n,light=(-.5,-.8),br=(3,9),a=.9):
    """一叢樹冠：用幾千個小點堆出來，迎光面亮、背光面暗"""
    for k in range(n):
        t=rng.random()*2*np.pi; q=np.sqrt(rng.random()); u,v=q*np.cos(t),q*np.sin(t)
        lum=np.clip(.5+.42*(u*light[0]+v*light[1])+rng.normal(0,.13),0,1); i=lum*(len(cols)-1); j=int(min(i,len(cols)-2)); c=cols[j]*(1-(i-j))+cols[j+1]*(i-j)
        r=rng.uniform(*br)*(1-.35*q); cv2.circle(im,(int((cx+u*rx)*16),int((cy+v*ry)*16)),int(r*16),tuple(float(z) for z in c),-1,cv2.LINE_AA,4)
def save(im,name,rng):
    im=np.clip(grain(im,rng),0,255).astype(np.uint8); im=cv2.resize(im,(1200,480),interpolation=cv2.INTER_AREA); cv2.imwrite(name+'.png',im[...,::-1]); cv2.imwrite(name+'.webp',im[...,::-1],[cv2.IMWRITE_WEBP_QUALITY,80])
def mist(im,rng,y,h,col,a):
    m=np.exp(-((Y-y)/h)**2)*(.45+.75*n2(rng,3,4,5)); m=np.clip(m*a,0,1)[...,None]; return im+(hexc(col)-im)*m
def spring():
    r=np.random.default_rng(11); im=grad([(0,'#3C4A7E'),(.35,'#6C6DA4'),(.62,'#C192B4'),(.8,'#F0BFC0'),(1,'#F6D5C8')])
    cl=np.clip((n2(r,3,9,6)-.5)*2.4,0,1)*np.exp(-((Y-420)/210)**2); im+= (hexc('#F7CFD2')-im)*(cl*.5)[...,None]
    im=screen(im,1620,600,470,'#FFD9BE',.6); im=glow(im,1620,520,32,'#FFF6E6',1,6)
    im=layer(im,560-150*n1(r,3,7,.5),'#9D8DBB','#E3B9C6',240); im=mist(im,r,690,60,'#F6D3D2',.7)
    im=layer(im,655-130*n1(r,4,7,.5),'#77739F','#D9A9BD',230); im=mist(im,r,765,55,'#F4CDD0',.75)
    im=layer(im,forest(r,735-80*n1(r,3,6,.5),900,16,34),'#5C5B84','#B98FAC',200)
    im=mist(im,r,830,45,'#F2C6CF',.6); im=im.astype(np.float32).copy()
    P=[hexc(c) for c in('#7E4A74','#B0678F','#DB8FB0','#F2B7CB','#FFE4EA')]
    def row(yb,rm,rx,cnt,dots,br,blur,trunk,pal):
        lay=im.copy(); 
        for x in np.linspace(-60,W+60,cnt)+r.uniform(-45,45,cnt):
            R=r.uniform(rm,rx); y=yb+22*np.sin(x/330.)+r.uniform(-10,10)
            if trunk: cv2.line(lay,(int(x),int(y+R*1.25)),(int(x+r.uniform(-10,10)),int(y)),(70.,48.,72.),max(2,int(R*.09)),cv2.LINE_AA)
            for _ in range(10): a=r.uniform(-1,1); canopy(lay,r,x+a*R*1.05,y-r.uniform(-.25,.6)*R*(1-abs(a)*.6),R*.55,R*.36,pal,dots,(.55,-.75),br)
        return cv2.GaussianBlur(lay,(0,0),blur) if blur else lay
    m=np.clip((Y-838)/40,0,1)[...,None]; im=(im*(1-m)+hexc('#B77FA4')*m).astype(np.float32)
    im=row(806,44,72,34,420,(1.6,4),1.0,True,P); im=mist(im,r,868,34,'#F2C6D4',.45).astype(np.float32).copy()
    im=row(948,92,130,21,620,(2.4,6.5),2.6,False,P)
    save(im,'sakura',r)
def summer():
    r=np.random.default_rng(5); im=grad([(0,'#0E4D73'),(.3,'#2C7FA3'),(.55,'#7DBBC4'),(.67,'#F3DDB4'),(.7,'#FBE3B0'),(1,'#FBE3B0')]); hz=655
    n=n2(r,4,10,7,.58); cl=np.clip((n-.52)*3.2,0,1)*np.exp(-((Y-470)/130)**2); sh=np.clip((cv2.GaussianBlur(n,(0,0),14)-.5)*3,0,1)
    im+=((hexc('#FFF1DA')*(1-sh[...,None]*.28)+hexc('#7FA6BE')*sh[...,None]*.28)-im)*(cl*.85)[...,None]
    im=screen(im,1500,630,430,'#FFD79A',.7); im=glow(im,1500,590,34,'#FFFBEF',1,6)
    im=layer(im,np.where(True,hz-np.clip(95*np.exp(-((np.arange(W)-2020)/250.)**2)+46*np.exp(-((np.arange(W)-1730)/150.)**2)-6,0,None)*(.75+.35*n1(r,14,6,.55)),0),'#4A7F98','#8DB7BC',150)
    # 海面：越近越深，橫向的碎光集中在太陽下方
    t=np.clip((Y-hz)/(H-hz),0,1); sea=(1-t[...,None])*hexc('#7CC0C4')+t[...,None]*hexc('#0B6480'); sea=np.repeat(sea,W,1) if sea.shape[1]==1 else sea
    w=np.zeros((H,W),np.float32)
    for y in range(hz,H):
        k=(y-hz)/(H-hz); f=int(420*(1-k)**1.5+26); w[y]=n1(np.random.default_rng(1000+int((y-hz)/(1+5*k))),f,3,.6)
    w=cv2.GaussianBlur(w,(0,0),1.3); sea=sea*(.84+.34*w[...,None])
    g=np.exp(-((X-1500)/(70+t*430))**2)*np.clip((w-.52+.1*(1-t))*5,0,1)*(1-.45*t); sea=sea+(hexc('#FFF0CC')-sea)*g[...,None]
    im=np.where((Y>=hz)[...,None],sea,im).astype(np.float32); im=mist(im,r,hz,16,'#FCE9C8',.55)
    # 前景沙灘與浪花
    s=905+34*np.sin(np.arange(W)/420.+1)-26*n1(r,3,4); m=np.clip((Y-s[None])/3+.5,0,1)[...,None]; im=im*(1-m)+(hexc('#EBCF9F')*(1+(n2(r,60,40,5)-.5)[...,None]*.14))*m
    f=n2(r,30,90,5); foam=np.exp(-((Y-s[None]+4)/11)**2)*np.clip((f-.3)*3,0,1)+np.exp(-((Y-s[None]+46)/7)**2)*np.clip((f-.5)*5,0,1)*.7; im=im+(hexc('#FFFDF6')-im)*np.clip(foam,0,1)[...,None]
    save(im,'sea',r)
def autumn():
    r=np.random.default_rng(23); im=grad([(0,'#43233F'),(.35,'#7C3E4F'),(.6,'#C9735A'),(.78,'#F0AE72'),(1,'#F6C68C')])
    cl=np.clip((n2(r,3,10,6)-.5)*2.4,0,1)*np.exp(-((Y-380)/190)**2); im+=(hexc('#F0A581')-im)*(cl*.45)[...,None]
    im=screen(im,1300,620,480,'#FFC070',.65); im=glow(im,1300,556,36,'#FFF1D4',1,6)
    im=layer(im,575-170*n1(r,3,7,.5),'#A5606A','#EBAA7C',250); im=mist(im,r,705,60,'#F7C795',.7)
    im=layer(im,forest(r,675-130*n1(r,4,6,.5),1100,14,30),'#8A4350','#E0935F',230); im=mist(im,r,780,50,'#F6BE86',.7)
    tex=(n2(r,160,90,4)-.5)*.5; im=layer(im,forest(r,765-80*n1(r,3,6,.5),700,26,54,.42),'#7A3038','#C8643C',210,tex=tex); im=mist(im,r,850,36,'#F2AF74',.5)
    im=im.astype(np.float32).copy(); pal=[['#5E1F2B','#96302F','#CE4F33','#EE8447','#FBBE78'],['#6E3420','#AE5A24','#E08A34','#F5B653','#FFE09A'],['#4C1C2C','#7F2733','#B63B38','#DD6246','#F49C6B']]
    m=np.clip((Y-850)/50,0,1)[...,None]; im=(im*(1-m)+hexc('#8E3B2E')*m).astype(np.float32)
    for y0,rm,rx,cnt,dots,rad,blur in((872,40,70,46,420,(1.6,4),1.0),(955,84,130,26,620,(2.4,6.5),2.6)):
        for x in np.linspace(-60,W+60,cnt)+r.uniform(-40,40,cnt):
            R=r.uniform(rm,rx); P=[hexc(c) for c in pal[r.choice(3,p=[.5,.2,.3])]]; y=y0+r.uniform(-14,14)
            for _ in range(9): a=r.uniform(-1,1); canopy(im,r,x+a*R*.85,y-r.uniform(-.3,.7)*R*(1-abs(a)*.6),R*.5,R*.4,P,dots,(-.5 if x>1300 else .5,-.75),rad)
        im=cv2.GaussianBlur(im,(0,0),blur) if blur<2 else np.where((Y>820)[...,None],cv2.GaussianBlur(im,(0,0),blur),im)
        if blur<2: im=mist(im,r,915,26,'#F0A070',.35).astype(np.float32).copy()
        im=im.astype(np.float32).copy()
    save(im,'maple',r)
def paste(im,pic,cx,cy,ang,sh=.5,off=(10,16),bl=16):
    # 帶真實陰影的貼紙：pic 是 RGBA
    h,w=pic.shape[:2]; M=cv2.getRotationMatrix2D((w/2,h/2),ang,1); M[0,2]+=cx-w/2; M[1,2]+=cy-h/2
    p=cv2.warpAffine(pic,M,(W,H),flags=cv2.INTER_AREA); a=p[...,3:]/255.
    s1=cv2.GaussianBlur(np.roll(a[...,0],off[::-1],(0,1)),(0,0),bl)[...,None]*sh; s2=cv2.GaussianBlur(np.roll(a[...,0],(4,2),(0,1)),(0,0),4)[...,None]*sh*.7
    s1[:120]=0; s2[:120]=0
    im=im*(1-np.clip(s1+s2,0,.85)); return im*(1-a)+p[...,:3]*a
def card(w,h,col,rng,tex=6,rad=6):
    c=np.zeros((h,w,4),np.float32); c[...,:3]=hexc(col)+cv2.GaussianBlur(rng.normal(0,1,(h,w)).astype(np.float32),(0,0),1.4)[...,None]*tex
    m=np.zeros((h,w),np.uint8); cv2.rectangle(m,(rad,rad),(w-rad-1,h-rad-1),255,-1); m=cv2.dilate(m,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*rad-1,2*rad-1))); c[...,3]=cv2.GaussianBlur(m,(0,0),.8); return c
def polaroid(src,rng,x0,w=300,h=350):
    c=card(w,h,'#F8F4EA',rng,3,5); q=cv2.imread(src+'.png')[...,::-1].astype(np.float32)[150:480,x0:x0+330]; q=cv2.resize(q,(w-36,h-92),interpolation=cv2.INTER_AREA); c[18:18+h-92,18:w-18,:3]=q*.96+8; return c
def journal():
    r=np.random.default_rng(3)
    # 墨綠布面
    im=np.repeat(np.repeat(hexc('#33554A')[None,None],H,0),W,1).copy()
    wv=np.sin(X*np.pi/3.2)*.5+np.sin(Y*np.pi/3.2)*.5; n=n2(r,420,170,3,.6)-.5; im*=1+(wv*.045+n*.16)[...,None]
    im*=(1.12-.34*np.clip(np.sqrt(((X-1500)/1700)**2+((Y-300)/900)**2),0,1))[...,None]; im*=(.8+.24*np.clip(Y/420,0,1))[...,None]
    # 一張攤開的方格紙
    g=card(2700,560,'#EFE4CB',r,5,4); g[::44,:,:3]*=.94; g[:,::44,:3]*=.95; im=paste(im,g,1200,985,1.2,.5,(0,-8),20)
    tape=lambda w,h,c:(lambda t:(t.__setitem__((slice(None),slice(None),3),t[...,3]*.82),t)[1])(card(w,h,c,r,5,2))
    im=paste(im,polaroid('sea',r,640),1390,850,-7,.55); im=paste(im,tape(130,40,'#E0A565'),1405,686,-11,.2,(3,5),6)
    im=paste(im,polaroid('maple',r,440),2080,972,-4,.55); im=paste(im,tape(130,40,'#7FA79B'),2090,804,3,.2,(3,5),6)
    im=paste(im,polaroid('sakura',r,700),1740,880,6,.6); im=paste(im,tape(130,40,'#D98A7A'),1730,710,8,.2,(3,5),6)
    # 舊車票
    t=card(400,190,'#D9B67C',r,7,8); f=cv2.FONT_HERSHEY_DUPLEX; k=np.zeros((190,400),np.uint8)
    cv2.rectangle(k,(16,16),(383,173),255,3,cv2.LINE_AA)
    for y in range(24,168,14): cv2.line(k,(290,y),(290,y+7),255,2)
    cv2.putText(k,'TRAVEL',(40,72),f,1.35,255,3,cv2.LINE_AA); cv2.putText(k,'NOTES',(40,122),f,1.35,255,3,cv2.LINE_AA); cv2.putText(k,'No. 0204',(42,154),f,.7,255,1,cv2.LINE_AA); cv2.circle(k,(336,95),24,255,3,cv2.LINE_AA)
    ka=(k/255.*(.72+.28*r.random((190,400))))[...,None].astype(np.float32); t[...,:3]=t[...,:3]*(1-ka)+np.array((92,58,40),np.float32)*ka; im=paste(im,t,330,830,8,.5); 
    # 郵戳
    st=np.zeros((H,W),np.float32); 
    for R,k in((92,5),(64,3)): cv2.circle(st,(760,850),R,1.,k,cv2.LINE_AA)
    cv2.line(st,(690,850),(830,850),1.,3,cv2.LINE_AA)
    for k in range(4):
        p=np.array([[x,810+k*26+9*np.sin((x-850)/20.)] for x in range(862,1040,4)],np.int32); cv2.polylines(st,[p],False,1.,4,cv2.LINE_AA)
    st*=np.clip(.35+n2(r,150,70,4)*1.0,0,1)*.62; im=im+(hexc('#9C3B33')-im)*st[...,None]
    save(im.astype(np.float32),'journal',r)
if __name__=='__main__':
    spring();summer();autumn();journal()
    cv2.imwrite('t.png',np.vstack([cv2.imread(n+'.png') for n in('sakura','sea','maple','journal')]))
