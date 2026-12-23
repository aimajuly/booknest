// 统一确认对话框（基于原生 <dialog>）：支持确认/取消，以及可选的第三动作「备选」。
// 默认焦点在「取消」，Esc 视为取消；关闭后由浏览器把焦点还给触发元素。
let elements = null;
let pending = null;
let returnFocus = null;

function build() {
  if (elements) return elements;
  const dialog = document.createElement('dialog');
  dialog.id = 'confirm-dialog';
  dialog.className = 'panel confirm-dialog';
  dialog.setAttribute('aria-labelledby', 'confirm-dialog-title');
  dialog.setAttribute('aria-describedby', 'confirm-dialog-message');

  const title = document.createElement('h2');
  title.id = 'confirm-dialog-title';
  const message = document.createElement('p');
  message.id = 'confirm-dialog-message';
  const actions = document.createElement('div');
  actions.className = 'confirm-dialog-actions';

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'button';
  cancel.dataset.confirmCancel = '';
  cancel.textContent = '取消';
  const alternate = document.createElement('button');
  alternate.type = 'button';
  alternate.className = 'button';
  alternate.dataset.confirmAlternate = '';
  alternate.hidden = true;
  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'button primary';
  confirm.dataset.confirmOk = '';
  confirm.textContent = '确定';
  actions.append(cancel, alternate, confirm);
  dialog.append(title, message, actions);
  document.body.append(dialog);

  const settle = value => {
    if (!pending) return;
    const { resolve } = pending;
    pending = null;
    const target = returnFocus;
    returnFocus = null;
    if (dialog.open) dialog.close();
    if (target?.isConnected) {
      target.focus({ preventScroll: true });
      setTimeout(() => {
        if (!document.querySelector('dialog[open]')) target.focus({ preventScroll: true });
      }, 0);
    }
    resolve(value);
  };
  cancel.addEventListener('click', () => settle('cancel'));
  alternate.addEventListener('click', () => settle('alternate'));
  confirm.addEventListener('click', () => settle('confirm'));
  dialog.addEventListener('cancel', event => { event.preventDefault(); settle('cancel'); });
  dialog.addEventListener('close', () => { if (pending) settle('cancel'); });

  elements = { dialog, title, message, actions, cancel, alternate, confirm };
  return elements;
}

export function confirmDialog({
  title = '请确认', message = '', confirmText = '确定', cancelText = '取消', alternateText = '', tone = 'default',
} = {}) {
  const el = build();
  if (pending) {
    const previous = pending;
    pending = null;
    previous.resolve('cancel');
  }
  el.title.textContent = title;
  el.message.textContent = message;
  el.message.hidden = !message;
  el.cancel.textContent = cancelText;
  el.confirm.textContent = confirmText;
  el.confirm.classList.toggle('danger', tone === 'danger');
  el.confirm.classList.toggle('primary', tone !== 'danger');
  el.alternate.hidden = !alternateText;
  el.alternate.textContent = alternateText;
  return new Promise(resolve => {
    returnFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    pending = { resolve, tone };
    el.dialog.showModal();
    el.cancel.focus({ preventScroll: true });
  });
}

export async function confirmAction(options = {}) {
  return (await confirmDialog(options)) === 'confirm';
}
