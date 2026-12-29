// Seller account security only. Passwords are never stored or logged.
function createSellerPasswordDialog({ auth, createVerifier, canOpen, userId }) {
  const dialog=document.createElement('dialog');
  dialog.id='seller-password-dialog';dialog.className='seller-password-dialog';
  dialog.setAttribute('aria-labelledby','seller-password-title');
  dialog.setAttribute('aria-describedby','seller-password-help');
  dialog.innerHTML=`<header><div><h2 id="seller-password-title">Change Password</h2><p id="seller-password-help">Verify your current password to update your account securely.</p></div><button type="button" data-password-close aria-label="Close password dialog">&times;</button></header>
    <form id="seller-password-form" novalidate>
      ${[['current','Current Password','current-password'],['new','New Password','new-password'],['confirm','Confirm New Password','new-password']].map(([name,label,autocomplete])=>`<label for="seller-password-${name}">${label}<span class="seller-password-input"><input id="seller-password-${name}" name="${name}" type="password" autocomplete="${autocomplete}" required ${name==='new'?'minlength="6"':''}><button type="button" data-password-toggle="${name}" aria-label="Show ${label.toLowerCase()}" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></span></label>`).join('')}
      <small class="seller-password-hint">Use at least 6 characters. Your account's additional password rules still apply.</small>
      <p id="seller-password-status" role="status" aria-live="polite"></p>
      <footer><button type="button" data-password-cancel>Cancel</button><button type="submit">Update Password</button></footer>
    </form>`;
  document.body.append(dialog);
  const form=dialog.querySelector('form'),status=dialog.querySelector('[role=status]'),submit=form.querySelector('[type=submit]');
  let busy=false,returnFocus=null,generation=0;
  const inputs=()=>Array.from(form.querySelectorAll('input'));
  function revealReset(){inputs().forEach(i=>{i.type='password';i.setCustomValidity('');i.removeAttribute('aria-invalid')});dialog.querySelectorAll('[data-password-toggle]').forEach(b=>{b.setAttribute('aria-pressed','false');b.setAttribute('aria-label','Show '+b.dataset.passwordToggle.replace('confirm','confirm new')+' password')})}
  function setBusy(value){busy=value;form.setAttribute('aria-busy',String(value));dialog.querySelectorAll('button').forEach(b=>b.disabled=value);inputs().forEach(i=>i.readOnly=value);submit.textContent=value?'Updating...':'Update Password'}
  function message(text,ok=false){status.textContent=text;status.className=ok?'success':'error'}
  function invalid(field,text){const input=form.elements.namedItem(field);message(text);if(input){input.readOnly=false;input.setCustomValidity(text);input.setAttribute('aria-invalid','true');input.reportValidity()}}
  function clear(){form.reset();revealReset();status.textContent='';status.className='';setBusy(false)}
  function close({force=false,restoreFocus=true}={}){if(busy&&!force)return false;generation++;if(dialog.open)dialog.close();clear();const focus=returnFocus;returnFocus=null;if(restoreFocus&&focus?.isConnected)focus.focus({preventScroll:true});return true}
  function open(trigger){if(!canOpen())return false;if(dialog.open)return true;clear();returnFocus=trigger||document.activeElement;dialog.showModal();form.elements.current.focus({preventScroll:true});return true}
  dialog.querySelector('[data-password-close]').onclick=()=>close();dialog.querySelector('[data-password-cancel]').onclick=()=>close();
  dialog.addEventListener('cancel',e=>{e.preventDefault();close()});
  dialog.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();if(busy)e.preventDefault()}});
  dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close()}});
  dialog.querySelectorAll('[data-password-toggle]').forEach(button=>button.addEventListener('click',()=>{const input=form.elements.namedItem(button.dataset.passwordToggle),show=input.type==='password';input.type=show?'text':'password';button.setAttribute('aria-pressed',String(show));button.setAttribute('aria-label',(show?'Hide ':'Show ')+button.dataset.passwordToggle.replace('confirm','confirm new')+' password')}));
  form.addEventListener('input',()=>{inputs().forEach(i=>{i.setCustomValidity('');i.removeAttribute('aria-invalid')});status.textContent='';status.className=''});
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(busy)return;
    inputs().forEach(i=>{i.setCustomValidity('');i.removeAttribute('aria-invalid')});
    if(!form.reportValidity())return;
    const current=form.elements.current.value,next=form.elements.new.value,confirmation=form.elements.confirm.value;
    if(next!==confirmation){invalid('confirm','New passwords do not match.');return}
    if(next===current){invalid('new','Choose a password different from your current password.');return}
    const active=++generation;let verifier,phase='identity';setBusy(true);message('Verifying your account...');
    try{
      if(!canOpen())throw {safe:'Your session changed. Sign in again before changing your password.'};
      const account=await auth.getUser(),who=account.data?.user;
      if(account.error||!who?.email||who.id!==userId())throw {safe:'Your session has expired. Sign in again and retry.'};
      phase='verify';verifier=createVerifier();
      const proof=await verifier.auth.signInWithPassword({email:who.email,password:current});
      if(proof.error){if(['over_request_rate_limit','over_email_send_rate_limit'].includes(proof.error.code))throw {safe:'Too many attempts. Wait a moment before retrying.'};if(proof.error.code==='invalid_credentials'||proof.error.status===400)throw {field:'current',safe:'Current password is incorrect.'};throw {safe:'Current password could not be verified. Check your connection and retry.'}}
      if(proof.data?.user?.id!==who.id||!proof.data?.session)throw {safe:'Account verification could not be confirmed. Sign in again.'};
      const latest=await auth.getUser();
      if(active!==generation||!dialog.open)return;
      if(latest.error||latest.data?.user?.id!==who.id||userId()!==who.id||!canOpen())throw {safe:'Your session changed. Sign in again before changing your password.'};
      phase='update';message('Updating your password...');
      const result=await auth.updateUser({password:next,current_password:current});
      if(active!==generation)return;
      if(result.error){const code=result.error.code;
        if(code==='weak_password')throw {field:'new',safe:'Choose a stronger password that meets your account security requirements.'};
        if(code==='same_password')throw {field:'new',safe:'Choose a password different from your current password.'};
        if(['reauthentication_needed','reauthentication_not_valid','session_not_found','refresh_token_not_found'].includes(code))throw {safe:'Sign out and sign in again, then retry this password change.'};
        if(['invalid_credentials','current_password_invalid'].includes(code))throw {field:'current',safe:'Current password could not be verified. Check it and retry.'};
        throw {safe:'Password change could not be confirmed. Try signing in before retrying.'};
      }
      if(result.data?.user?.id!==who.id)throw {safe:'Password change could not be confirmed. Try signing in before retrying.'};
      form.reset();revealReset();message('Password updated successfully.',true);dialog.querySelector('[data-password-close]').focus({preventScroll:true});
    }catch(error){if(active===generation){const text=error.safe||(phase==='update'?'Password change could not be confirmed. Try signing in before retrying.':'Unable to verify your account. Check your connection and retry.');if(error.field)invalid(error.field,text);else message(text)}}
    finally{if(active===generation){setBusy(false);if(status.className==='success')dialog.querySelector('[data-password-close]').focus({preventScroll:true})}if(verifier)try{await verifier.auth.signOut({scope:'local'})}catch{ /* Ephemeral verification session only. */ }}
  });
  return {open,close,isOpen:()=>dialog.open};
}
