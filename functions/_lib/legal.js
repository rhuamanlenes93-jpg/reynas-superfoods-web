/* Páginas legales: Libro de Reclamaciones, Política de privacidad y Términos.
   Los datos de la empresa (RUC, dirección, correo, enlace del libro…) se llenan desde el panel → Inicio → Datos de tu empresa. */
import { esc, layout } from './seo.js';

const WA_TXT = 'WhatsApp +51 918 515 262';
const WA_URL = 'https://wa.me/51918515262';
const UPD = '24 de noviembre de 2026';

function emp(e = {}){
  return {
    rs: e.razon_social || "Reyna's Superfoods S.A.C.",
    ruc: e.ruc || '',
    dir: e.direccion || 'Lima, Perú',
    correo: e.correo || '',
    horario: e.horario || '',
    zona: e.zona || 'Lima y provincias',
    libro: /^https:\/\//.test(e.libro_url || '') ? e.libro_url : '',
    cambios: e.dias_cambio || '7',
    pagos: e.pagos || ''
  };
}
const WA2 = ` o al <a href="https://wa.me/51992595837" rel="noopener">+51 992 595 837</a>`;
const contacto = d => d.correo ? `al correo <a href="mailto:${esc(d.correo)}">${esc(d.correo)}</a> o por <a href="${WA_URL}" rel="noopener">${WA_TXT}</a>${WA2}` : `por <a href="${WA_URL}" rel="noopener">${WA_TXT}</a>${WA2}`;
const ficha = d => `<div class="pg-card-legal"><p><b>${esc(d.rs)}</b></p>${d.ruc ? `<p>RUC ${esc(d.ruc)}</p>` : ''}<p>Domicilio: ${esc(d.dir)}</p><p>Contacto: ${contacto(d)}</p>${d.horario ? `<p>Horario de atención: ${esc(d.horario)}</p>` : ''}</div>`;

const LIBRO_INFO = `<h2>¿Reclamo o queja?</h2>
<ul>
  <li><b>Reclamo:</b> no estás conforme con el producto que compraste (llegó dañado, no es el que pediste, faltó algo).</li>
  <li><b>Queja:</b> no estás conforme con la atención, aunque no tenga que ver directamente con el producto.</li>
</ul>
<h2>¿Cuándo te respondemos?</h2>
<p>Respondemos por escrito al correo o teléfono que indiques, en un plazo máximo de 15 días hábiles desde que registras tu reclamo o queja.</p>
<p>La formulación del reclamo no impide acudir a otras vías de solución de controversias ni es requisito previo para interponer una denuncia ante el Indecopi.</p>`;

const opt = (v, t, cur) => `<option value="${v}"${cur === v ? ' selected' : ''}>${t}</option>`;

export function libroPage({ origin, data, values = {}, error = '' }){
  const d = emp(data.empresa);
  const v = k => esc(values[k] || '');
  const ext = d.libro
    ? `<p class="pg-libro-alt">También puedes usar el <a href="${esc(d.libro)}" rel="noopener" target="_blank">Libro de Reclamaciones de Indecopi</a>.</p>` : '';
  const body = `<article class="pg-doc pg-lr">
<h1>Libro de Reclamaciones</h1>
<p class="pg-upd">Conforme a lo establecido en el Código de Protección y Defensa del Consumidor, este establecimiento cuenta con un Libro de Reclamaciones virtual a tu disposición.</p>
<h2>Datos del proveedor</h2>
${ficha(d)}
<form class="lr-form" method="post" action="/libro-de-reclamaciones" novalidate>
  ${error ? `<p class="lr-err" role="alert">${esc(error)}</p>` : ''}
  <fieldset><legend>1. Identificación del consumidor reclamante</legend>
    <label class="lr-f lr-2">Nombre completo<input name="name" required maxlength="120" autocomplete="name" value="${v('name')}"></label>
    <label class="lr-f">Tipo de documento<select name="doc_type">${opt('dni','DNI',values.doc_type)}${opt('ce','Carné de extranjería',values.doc_type)}${opt('pasaporte','Pasaporte',values.doc_type)}${opt('ruc','RUC',values.doc_type)}</select></label>
    <label class="lr-f">Número de documento<input name="doc_number" required maxlength="15" inputmode="numeric" value="${v('doc_number')}"></label>
    <label class="lr-f lr-2">Domicilio<input name="address" required maxlength="200" autocomplete="street-address" value="${v('address')}"></label>
    <label class="lr-f">Teléfono<input name="phone" maxlength="20" inputmode="tel" autocomplete="tel" value="${v('phone')}"></label>
    <label class="lr-f">Correo electrónico<input name="email" type="email" maxlength="120" autocomplete="email" value="${v('email')}"></label>
    <label class="lr-f lr-2"><span>Padre, madre o apoderado <small>(solo si eres menor de edad)</small></span><input name="guardian" maxlength="120" value="${v('guardian')}"></label>
  </fieldset>
  <fieldset><legend>2. Identificación del bien contratado</legend>
    <div class="lr-f lr-2 lr-radios" role="radiogroup" aria-label="Tipo de bien">
      <label><input type="radio" name="item_type" value="producto"${values.item_type !== 'servicio' ? ' checked' : ''}> Producto</label>
      <label><input type="radio" name="item_type" value="servicio"${values.item_type === 'servicio' ? ' checked' : ''}> Servicio</label>
    </div>
    <label class="lr-f lr-2">Descripción del producto o servicio<input name="item" required maxlength="200" placeholder="Ej.: Harina de maca negra 500 g" value="${v('item')}"></label>
    <label class="lr-f">Monto reclamado (S/)<input name="amount" inputmode="decimal" maxlength="12" placeholder="0.00" value="${v('amount')}"></label>
    <label class="lr-f"><span>Código de pedido <small>(si lo tienes)</small></span><input name="order_code" maxlength="20" placeholder="R-XXXX" value="${v('order_code')}"></label>
  </fieldset>
  <fieldset><legend>3. Detalle de la reclamación y pedido del consumidor</legend>
    <div class="lr-f lr-2 lr-radios" role="radiogroup" aria-label="Tipo">
      <label><input type="radio" name="kind" value="reclamo"${values.kind !== 'queja' ? ' checked' : ''}> <span><b>Reclamo</b>: disconformidad con el producto o servicio</span></label>
      <label><input type="radio" name="kind" value="queja"${values.kind === 'queja' ? ' checked' : ''}> <span><b>Queja</b>: disconformidad con la atención</span></label>
    </div>
    <label class="lr-f lr-2">Detalle<textarea name="detail" required maxlength="2000" rows="5">${v('detail')}</textarea></label>
    <label class="lr-f lr-2">Pedido<textarea name="request" required maxlength="1000" rows="3" placeholder="¿Qué solución esperas?">${v('request')}</textarea></label>
  </fieldset>
  <div class="lr-hp" aria-hidden="true"><label>No llenar<input name="website" tabindex="-1" autocomplete="off"></label></div>
  <label class="lr-ok"><input type="checkbox" name="acepto" value="1" required> <span>Declaro que los datos consignados son correctos y acepto que se usen para atender mi reclamo, según la <a href="/privacidad">política de privacidad</a>.</span></label>
  <button class="pg-btn pri" type="submit">Enviar reclamo</button>
  <p class="lr-note">Al enviar recibirás tu hoja de reclamación con su número. Guárdala o imprímela.</p>
</form>
${ext}
${LIBRO_INFO}
</article>`;
  return layout({ origin, path: '/libro-de-reclamaciones', title: "Libro de Reclamaciones | Reyna's Superfoods", description: `Libro de Reclamaciones virtual de ${d.rs}. Registra tu reclamo o queja y te respondemos en un máximo de 15 días hábiles.`, body, empresa: data.empresa, status: error ? 400 : 200 });
}

const DOC = { dni:'DNI', ce:'Carné de extranjería', pasaporte:'Pasaporte', ruc:'RUC' };
export function hojaPage({ origin, data, c }){
  const d = emp(data.empresa);
  const fecha = new Date(c.created_at).toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'long', timeStyle: 'short' });
  const row = (k, val) => val ? `<tr><th>${k}</th><td>${esc(val)}</td></tr>` : '';
  const body = `<article class="pg-doc pg-lr">
<div class="lr-done"><h1>Reclamo registrado</h1><p>Tu ${c.kind} fue registrado con el número <b>${esc(c.code)}</b>. Te responderemos en un plazo máximo de 15 días hábiles${c.email ? ' al correo ' + esc(c.email) : c.phone ? ' al teléfono ' + esc(c.phone) : ''}.</p>
<p><button class="pg-btn pri" type="button" data-print>Imprimir o guardar en PDF</button> <a class="pg-btn" href="/">Volver a la tienda</a></p></div>
<section class="lr-hoja">
<h2>Hoja de reclamación N.° ${esc(c.code)}</h2>
<p class="lr-fecha">Fecha: ${esc(fecha)}</p>
<table>
<tr><th colspan="2">Proveedor</th></tr>
${row('Razón social', d.rs)}${row('RUC', d.ruc)}${row('Domicilio', d.dir)}
<tr><th colspan="2">1. Consumidor reclamante</th></tr>
${row('Nombre', c.name)}${row(DOC[c.doc_type] || 'Documento', c.doc_number)}${row('Domicilio', c.address)}${row('Teléfono', c.phone)}${row('Correo', c.email)}${row('Padre, madre o apoderado', c.guardian)}
<tr><th colspan="2">2. Bien contratado</th></tr>
${row('Tipo', c.item_type === 'servicio' ? 'Servicio' : 'Producto')}${row('Descripción', c.item)}${row('Monto reclamado', c.amount ? 'S/ ' + Number(c.amount).toFixed(2) : '')}${row('Código de pedido', c.order_code)}
<tr><th colspan="2">3. Detalle de la reclamación</th></tr>
${row('Tipo', c.kind === 'queja' ? 'Queja' : 'Reclamo')}${row('Detalle', c.detail)}${row('Pedido', c.request)}
<tr><th colspan="2">4. Observaciones y acciones adoptadas por el proveedor</th></tr>
<tr><td colspan="2">Pendiente de respuesta (plazo máximo: 15 días hábiles).</td></tr>
</table>
<p class="lr-small">La formulación del reclamo no impide acudir a otras vías de solución de controversias ni es requisito previo para interponer una denuncia ante el Indecopi.</p>
</section>
<script src="/assets/js/libro.js" defer></script>
</article>`;
  const res = layout({ origin, path: '/libro-de-reclamaciones', title: `Hoja de reclamación ${c.code} | Reyna's Superfoods`, description: 'Hoja de reclamación', body, empresa: data.empresa });
  res.headers.set('Cache-Control', 'no-store'); res.headers.set('X-Robots-Tag', 'noindex');
  return res;
}

export function privacidadPage({ origin, data }){
  const d = emp(data.empresa);
  const body = `<article class="pg-doc">
<h1>Política de privacidad</h1>
<p class="pg-upd">Última actualización: ${UPD}</p>
<p>En ${esc(d.rs)} cuidamos tus datos personales. Esta política explica qué datos recogemos en esta página, para qué los usamos y cómo puedes ejercer tus derechos, de acuerdo con la Ley N.° 29733, Ley de Protección de Datos Personales, y su reglamento.</p>
<h2>1. Quién es responsable de tus datos</h2>
${ficha(d)}
<h2>2. Qué datos recogemos</h2>
<ul>
  <li><b>Cuando armas un pedido:</b> tu nombre, tu distrito o provincia, la nota que escribas y los productos que eliges. Se guarda una copia del pedido para poder atenderlo.</li>
  <li><b>Cuando nos escribes por WhatsApp:</b> tu número de teléfono y lo que nos escribas, para coordinar el pago y el envío.</li>
  <li><b>Si pides boleta o factura:</b> tu DNI o RUC, nombre o razón social y dirección, porque los exige SUNAT.</li>
  <li><b>Estadísticas anónimas:</b> qué productos se agregan al carrito, sin ningún dato que te identifique.</li>
</ul>
<h2>3. Para qué los usamos</h2>
<ul>
  <li>Atender tu pedido, coordinar el pago, la entrega y la atención posventa.</li>
  <li>Emitir tu boleta o factura electrónica.</li>
  <li>Responder tus consultas, reclamos y quejas.</li>
  <li>Saber qué productos interesan más, para mejorar la tienda.</li>
</ul>
<p>No vendemos ni alquilamos tus datos. Solo te enviaremos promociones si nos das tu permiso aparte, y puedes retirarlo cuando quieras.</p>
<h2>4. Con quién se comparten</h2>
<p>Para que la tienda funcione usamos proveedores que guardan o procesan los datos por encargo nuestro: Supabase (base de datos), Cloudflare (alojamiento de la página), WhatsApp de Meta (mensajería) y el proveedor de facturación electrónica autorizado por SUNAT. Algunos de estos servicios tienen servidores fuera del Perú, por lo que puede haber transferencia internacional de datos, siempre con medidas de seguridad. También entregaremos datos a autoridades cuando la ley lo exija.</p>
<h2>5. Cuánto tiempo los guardamos</h2>
<p>Los datos de pedidos se guardan mientras sean necesarios para atenderte y por el tiempo que exigen las normas tributarias y de protección al consumidor. Puedes pedir que borremos tu pedido del historial cuando ya no sea necesario.</p>
<h2>6. Tus derechos</h2>
<p>Puedes pedir acceso, rectificación, cancelación u oposición al uso de tus datos (derechos ARCO), y revocar tu consentimiento. Escríbenos ${contacto(d)} indicando tu nombre y lo que necesitas; te respondemos dentro de los plazos de ley. Si no estás conforme con la respuesta, puedes acudir a la Autoridad Nacional de Protección de Datos Personales del Ministerio de Justicia y Derechos Humanos.</p>
<h2>7. Cookies y almacenamiento</h2>
<p>No usamos cookies de publicidad ni de rastreo. La página guarda en tu propio navegador los productos de tu carrito para que no se pierdan al recargar; puedes borrarlos desde la configuración de tu navegador.</p>
<h2>8. Consentimiento</h2>
<p>Al marcar la casilla “Acepto la política de privacidad” antes de enviar tu pedido, autorizas el uso de tus datos para los fines de esta política.</p>
</article>`;
  return layout({ origin, path: '/privacidad', title: "Política de privacidad | Reyna's Superfoods", description: `Cómo ${d.rs} usa y protege tus datos personales según la Ley 29733.`, body, empresa: data.empresa });
}

export function terminosPage({ origin, data }){
  const d = emp(data.empresa);
  const body = `<article class="pg-doc">
<h1>Términos, envíos y devoluciones</h1>
<p class="pg-upd">Última actualización: ${UPD}</p>
<h2>1. Quiénes somos</h2>
${ficha(d)}
<h2>2. Cómo se compra</h2>
<p>En esta página eliges los productos y envías tu pedido por WhatsApp. El pedido se confirma cuando te respondemos con el total (productos más envío) y realizas el pago. Enviar el mensaje no te obliga a comprar.</p>
<h2>3. Precios y pagos</h2>
<ul>
  <li>Los precios están en soles (S/). Cuando un producto no muestra precio, te lo indicamos por WhatsApp antes de que pagues.</li>
  <li>El costo de envío se suma al total y te lo decimos antes del pago.</li>
  <li>${d.pagos ? `Medios de pago: ${esc(d.pagos)}. Te enviamos los datos de pago por WhatsApp.` : 'Te indicamos los medios de pago por WhatsApp.'}</li>
  <li>Emitimos boleta o factura electrónica por cada venta.</li>
</ul>
<h2>4. Envíos</h2>
<p>Enviamos a ${esc(d.zona)}. El plazo y el costo dependen del destino y de la cantidad, y te los confirmamos antes de pagar. Al recibir, revisa que el paquete esté cerrado y completo.</p>
<h2>5. Cambios y devoluciones</h2>
<ul>
  <li>Si el producto llegó dañado, abierto, vencido o no es el que pediste, avísanos dentro de los ${esc(d.cambios)} días calendario siguientes a la entrega, con una foto del producto y del empaque.</li>
  <li>Te lo cambiamos por el producto correcto o te devolvemos el dinero, a tu elección, sin costo para ti.</li>
  <li>Por tratarse de alimentos, no aceptamos devoluciones de productos abiertos o usados que estaban en buen estado.</li>
</ul>
<h2>6. Información de los productos</h2>
<p>Los valores nutricionales que mostramos son referenciales, por 100 g, tomados de tablas oficiales de composición de alimentos. Nuestros productos son alimentos: no son medicamentos ni reemplazan una consulta médica. Si estás embarazada, das de lactar, tienes alguna enfermedad o tomas medicamentos, consulta a tu médico antes de consumir hierbas o superalimentos. Las fotos son referenciales.</p>
<h2>7. Reclamos</h2>
<p>Si algo salió mal, escríbenos ${contacto(d)} o usa nuestro <a href="/libro-de-reclamaciones">Libro de Reclamaciones</a>.</p>
<h2>8. Ley aplicable</h2>
<p>Estos términos se rigen por las leyes del Perú, en particular el Código de Protección y Defensa del Consumidor.</p>
</article>`;
  return layout({ origin, path: '/terminos', title: "Términos, envíos y devoluciones | Reyna's Superfoods", description: `Cómo comprar en ${d.rs}: precios, pagos, envíos a ${d.zona}, cambios y devoluciones.`, body, empresa: data.empresa });
}
