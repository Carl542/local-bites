// Appearance UI only. Uses the existing localbites-dark preference; never reads Auth storage.
function applyBuyerThemePreference(){
  if(!['buyer','browse','orders','receipt'].includes(document.body.dataset.localbitesPage))return;
  try{document.body.classList.toggle('dark-mode',localStorage.getItem('localbites-dark')==='1')}catch{ /* Keep the default appearance if storage is unavailable. */ }
}
function createBuyerAppearance({canOpen,onThemeChange}){
  const dialog=document.createElement('dialog');dialog.id='buyer-settings-dialog';dialog.className='buyer-appearance-dialog';
  dialog.setAttribute('aria-labelledby','buyer-settings-title');dialog.setAttribute('aria-describedby','buyer-settings-help');
  dialog.innerHTML=`<header><div><h2 id="buyer-settings-title">Settings</h2><p id="buyer-settings-help">Choose your preferred LocalBites appearance.</p></div><button type="button" data-appearance-close aria-label="Close settings">&times;</button></header>
    <section aria-labelledby="buyer-appearance-title"><h3 id="buyer-appearance-title">Appearance</h3><p>Your choice is saved on this browser.</p><div class="buyer-appearance-options">
    <button type="button" data-buyer-theme="light" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/></svg><span><strong>Light Mode</strong><small>Original LocalBites appearance</small></span><i aria-hidden="true"></i></button>
    <button type="button" data-buyer-theme="dark" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15a9 9 0 1 1-12-12 7 7 0 0 0 12 12Z"/></svg><span><strong>Dark Mode</strong><small>Comfortable low-light viewing</small></span><i aria-hidden="true"></i></button></div></section><footer><button type="button" data-appearance-close>Done</button></footer>`;
  document.body.append(dialog);let returnFocus=null;
  function sync(){const mode=document.body.classList.contains('dark-mode')?'dark':'light';dialog.querySelectorAll('[data-buyer-theme]').forEach(b=>{const selected=b.dataset.buyerTheme===mode;b.classList.toggle('selected',selected);b.setAttribute('aria-pressed',String(selected))})}
  function close({restoreFocus=true}={}){if(dialog.open)dialog.close();const target=returnFocus;returnFocus=null;if(restoreFocus&&target?.isConnected)target.focus({preventScroll:true})}
  function open(trigger){if(!canOpen())return false;if(dialog.open)return true;returnFocus=trigger||document.activeElement;sync();dialog.showModal();dialog.querySelector('.selected').focus({preventScroll:true});return true}
  dialog.querySelectorAll('[data-appearance-close]').forEach(b=>b.addEventListener('click',()=>close()));
  dialog.querySelectorAll('[data-buyer-theme]').forEach(b=>b.addEventListener('click',()=>{if(canOpen()){onThemeChange(b.dataset.buyerTheme==='dark');sync()}}));
  dialog.addEventListener('cancel',e=>{e.preventDefault();close()});dialog.addEventListener('keydown',e=>{if(e.key==='Escape')e.stopPropagation()});
  dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close()}});
  return {open,close,sync,isOpen:()=>dialog.open};
}
if(document.body.dataset.localbitesPage==='receipt'){
  applyBuyerThemePreference();
  window.addEventListener('storage',e=>{if(e.key==='localbites-dark')applyBuyerThemePreference()});
}
