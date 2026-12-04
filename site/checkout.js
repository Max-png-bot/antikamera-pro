/* Shared checkout for EN / ZH / JA / KO landing pages. */
(function () {
  'use strict';
  var lang = (document.documentElement.lang || 'en').toLowerCase().slice(0, 2);
  var T = {
    en: {
      verify: 'Verify payment', invalidHash: 'Enter the 64-character transaction hash from your USDT TRC20 transfer.', checking: 'Checking the transaction on TRON…',
      hotelReady: 'Payment confirmed. Open the app; the 24-hour period starts with your first real scan.',
      lifetimeReady: 'Payment confirmed. Open the app to activate PRO Forever.', open: 'Open app →',
      not_found: 'Transaction not found yet. Wait 1–2 minutes after transfer and retry.',
      below: 'The selected plan requires at least {amount} USDT received by the wallet.',
      bad_plan: 'Unknown plan. Choose one of the listed options.', session_required: 'Refresh this page and retry so the license is tied to this browser.',
      wrong_recipient: 'The transfer went to the wrong address.', wrong_token: 'The transfer was not the official USDT TRC20 token.',
      already_used: 'This transaction hash has already been redeemed.', processing: 'This payment is already being checked. Retry in a minute.',
      rate_limited: 'Too many attempts. Wait a while and retry.', api_busy: 'The blockchain API is busy. Retry in a minute.',
      aml_risk: 'Payment needs a manual security review. Contact support before requesting a refund.',
      aml_review: 'Payment is under manual security review. Access will be issued after review.',
      unavailable: 'Automatic verification is temporarily unavailable. Do not send another payment; save the hash and contact support.',
      plans: {
        hotel24: 'Hotel check · 24 hours — countdown starts on first real scan',
        lifetime: 'PRO Forever · permanent access'
      }
    },
    zh: {
      verify: '验证付款', invalidHash: '请输入 USDT TRC20 转账记录中的 64 位交易哈希。', checking: '正在 TRON 区块链上核实交易…',
      hotelReady: '付款已确认。打开应用；首次实际扫描时开始计算 24 小时。',
      lifetimeReady: '付款已确认。打开应用以激活永久 PRO。', open: '打开应用 →',
      not_found: '尚未找到该交易。转账后等 1–2 分钟再试。',
      below: '所选套餐要求钱包实际收到至少 {amount} USDT。',
      bad_plan: '套餐无效，请选择列表中的套餐。', session_required: '请刷新此页后重试，以便将许可证绑定到当前浏览器。',
      wrong_recipient: '转账发到了错误的地址。', wrong_token: '转入的不是官方 USDT TRC20 代币。',
      already_used: '该交易哈希已兑换。', processing: '该付款正在核实，请一分钟后重试。',
      rate_limited: '尝试过于频繁，请稍后再试。', api_busy: '区块链 API 繁忙，请一分钟后重试。',
      aml_risk: '付款需要人工安全审核。申请退款前请联系支持。',
      aml_review: '付款正在人工安全审核，审核通过后会开通访问权限。',
      unavailable: '自动核实暂时不可用。请勿重复付款；保存交易哈希并联系支持。',
      plans: {
        hotel24: '酒店检查 · 24 小时 — 首次实际扫描时开始计时',
        lifetime: '永久 PRO · 永久访问'
      }
    },
    ja: {
      verify: '支払いを確認', invalidHash: 'USDT TRC20の送金履歴にある64文字の取引ハッシュを入力してください。', checking: 'TRONブロックチェーンで取引を確認しています…',
      hotelReady: '支払いを確認しました。アプリを開いてください。24時間は最初の実スキャンで始まります。',
      lifetimeReady: '支払いを確認しました。アプリを開いてPRO永久版を有効にしてください。', open: 'アプリを開く →',
      not_found: '取引がまだ見つかりません。送金後1〜2分待って再試行してください。',
      below: '選択したプランでは、ウォレットへの着金額が {amount} USDT 以上必要です。',
      bad_plan: 'プランが不明です。表示された選択肢から選んでください。', session_required: 'このブラウザーにライセンスを紐づけるため、ページを更新して再試行してください。',
      wrong_recipient: '誤ったアドレスに送金されました。', wrong_token: '公式USDT TRC20トークンではありません。',
      already_used: 'この取引ハッシュはすでに使用されています。', processing: 'この支払いは確認中です。1分後に再試行してください。',
      rate_limited: '試行回数が多すぎます。しばらく待ってから再試行してください。', api_busy: 'ブロックチェーンAPIが混雑しています。1分後に再試行してください。',
      aml_risk: '支払いは手動のセキュリティ審査が必要です。返金を依頼する前にサポートへご連絡ください。',
      aml_review: '支払いは手動審査中です。審査後にアクセスが有効になります。',
      unavailable: '自動確認が一時的に利用できません。再送金せず、ハッシュを保存してサポートへご連絡ください。',
      plans: {
        hotel24: 'ホテル確認 · 24時間 — 最初の実スキャンから開始',
        lifetime: 'PRO永久版 · 永久アクセス'
      }
    },
    ko: {
      verify: '결제 확인', invalidHash: 'USDT TRC20 송금 내역의 64자리 거래 해시를 입력하세요.', checking: 'TRON 블록체인에서 거래를 확인하는 중…',
      hotelReady: '결제가 확인되었습니다. 앱을 여세요. 24시간은 첫 실제 스캔에서 시작됩니다.',
      lifetimeReady: '결제가 확인되었습니다. 앱을 열어 PRO 평생 이용을 활성화하세요.', open: '앱 열기 →',
      not_found: '거래를 아직 찾지 못했습니다. 송금 후 1~2분 기다렸다가 다시 시도하세요.',
      below: '선택한 요금제는 지갑에 최소 {amount} USDT가 입금되어야 합니다.',
      bad_plan: '알 수 없는 요금제입니다. 목록에서 선택하세요.', session_required: '이 브라우저에 라이선스를 연결하려면 페이지를 새로고침한 후 다시 시도하세요.',
      wrong_recipient: '잘못된 주소로 송금되었습니다.', wrong_token: '공식 USDT TRC20 토큰이 아닙니다.',
      already_used: '이 거래 해시는 이미 사용되었습니다.', processing: '이 결제는 이미 확인 중입니다. 1분 후 다시 시도하세요.',
      rate_limited: '시도가 너무 많습니다. 잠시 후 다시 시도하세요.', api_busy: '블록체인 API가 바쁩니다. 1분 후 다시 시도하세요.',
      aml_risk: '결제에 수동 보안 검토가 필요합니다. 환불을 요청하기 전에 지원팀에 문의하세요.',
      aml_review: '결제가 수동 보안 검토 중입니다. 검토 후 이용 권한이 발급됩니다.',
      unavailable: '자동 확인을 일시적으로 사용할 수 없습니다. 재송금하지 말고 해시를 저장한 뒤 지원팀에 문의하세요.',
      plans: {
        hotel24: '호텔 점검 · 24시간 — 첫 실제 스캔부터 시작',
        lifetime: 'PRO 평생 이용 · 영구 액세스'
      }
    }
  };
  var EXTRA = {
  "ar": {
    "verify": "تحقق من الدفع",
    "invalidHash": "أدخل بصمة المعاملة المكوّنة من 64 حرفًا من سجل تحويل USDT TRC20.",
    "checking": "جارٍ التحقق من المعاملة على شبكة TRON…",
    "hotelReady": "تم تأكيد الدفع. افتح التطبيق؛ تبدأ الـ24 ساعة عند أول فحص فعلي.",
    "lifetimeReady": "تم تأكيد الدفع. افتح التطبيق لتفعيل PRO مدى الحياة.",
    "open": "افتح التطبيق ←",
    "not_found": "لم نعثر على المعاملة بعد. انتظر دقيقة أو دقيقتين بعد التحويل ثم أعد المحاولة.",
    "below": "تتطلب الخطة المختارة وصول {amount} USDT على الأقل إلى المحفظة.",
    "bad_plan": "الخطة غير معروفة. اختر أحد الخيارين الظاهرين.",
    "session_required": "حدّث الصفحة ثم أعد المحاولة لربط الترخيص بهذا المتصفح.",
    "wrong_recipient": "تم التحويل إلى عنوان غير صحيح.",
    "wrong_token": "الرمز المحوّل ليس USDT الرسمي على شبكة TRC20.",
    "already_used": "سبق استخدام بصمة هذه المعاملة.",
    "processing": "يجري التحقق من هذا الدفع بالفعل. أعد المحاولة بعد دقيقة.",
    "rate_limited": "محاولات كثيرة. انتظر قليلًا ثم أعد المحاولة.",
    "api_busy": "واجهة البلوكشين مشغولة. أعد المحاولة بعد دقيقة.",
    "aml_risk": "يتطلب الدفع مراجعة أمنية يدوية. تواصل مع الدعم لمعالجة الدفع.",
    "aml_review": "الدفع قيد مراجعة أمنية يدوية؛ سيُفعّل الوصول بعد المراجعة.",
    "unavailable": "التحقق الآلي غير متاح مؤقتًا. لا ترسل دفعة أخرى؛ احتفظ ببصمة المعاملة وتواصل مع الدعم.",
    "plans": {
      "hotel24": "فحص الفندق · 24 ساعة — يبدأ العد عند أول فحص فعلي",
      "lifetime": "PRO مدى الحياة · وصول دائم"
    }
  },
  "de": {
    "verify": "Zahlung prüfen",
    "invalidHash": "Gib den 64-stelligen Transaktionshash aus deinem USDT-TRC20-Verlauf ein.",
    "checking": "Transaktion auf der TRON-Blockchain wird geprüft…",
    "hotelReady": "Zahlung bestätigt. Öffne die App; die 24 Stunden beginnen beim ersten echten Scan.",
    "lifetimeReady": "Zahlung bestätigt. Öffne die App, um PRO dauerhaft zu aktivieren.",
    "open": "App öffnen →",
    "not_found": "Transaktion noch nicht gefunden. Warte nach der Überweisung 1–2 Minuten und versuche es erneut.",
    "below": "Für den gewählten Tarif müssen mindestens {amount} USDT in der Wallet eingehen.",
    "bad_plan": "Unbekannter Tarif. Wähle eine der angezeigten Optionen.",
    "session_required": "Aktualisiere die Seite und versuche es erneut, damit die Lizenz diesem Browser zugeordnet wird.",
    "wrong_recipient": "Die Überweisung ging an eine falsche Adresse.",
    "wrong_token": "Übertragen wurde nicht das offizielle USDT auf TRC20.",
    "already_used": "Dieser Transaktionshash wurde bereits eingelöst.",
    "processing": "Diese Zahlung wird bereits geprüft. Versuche es in einer Minute erneut.",
    "rate_limited": "Zu viele Versuche. Warte kurz und versuche es erneut.",
    "api_busy": "Die Blockchain-API ist ausgelastet. Versuche es in einer Minute erneut.",
    "aml_risk": "Die Zahlung benötigt eine manuelle Sicherheitsprüfung. Wende dich zur Klärung an den Support.",
    "aml_review": "Die Zahlung wird manuell geprüft; der Zugang wird nach der Prüfung freigeschaltet.",
    "unavailable": "Die automatische Prüfung ist vorübergehend nicht verfügbar. Bitte nicht erneut zahlen; sichere den Hash und kontaktiere den Support.",
    "plans": {
      "hotel24": "Hotel-Check · 24 Stunden — Start beim ersten echten Scan",
      "lifetime": "PRO dauerhaft · dauerhafter Zugang"
    }
  },
  "es": {
    "verify": "Verificar pago",
    "invalidHash": "Introduce el hash de transacción de 64 caracteres del historial de tu transferencia USDT TRC20.",
    "checking": "Comprobando la transacción en la red TRON…",
    "hotelReady": "Pago confirmado. Abre la app; las 24 horas empiezan con el primer escaneo real.",
    "lifetimeReady": "Pago confirmado. Abre la app para activar PRO para siempre.",
    "open": "Abrir la app →",
    "not_found": "Aún no encontramos la transacción. Espera 1–2 minutos tras transferir y vuelve a intentarlo.",
    "below": "El plan elegido requiere que la cartera reciba al menos {amount} USDT.",
    "bad_plan": "Plan desconocido. Elige una de las opciones mostradas.",
    "session_required": "Actualiza la página y vuelve a intentarlo para vincular la licencia a este navegador.",
    "wrong_recipient": "La transferencia se envió a una dirección incorrecta.",
    "wrong_token": "El token transferido no es el USDT oficial en TRC20.",
    "already_used": "Este hash de transacción ya se ha canjeado.",
    "processing": "Este pago ya se está comprobando. Vuelve a intentarlo en un minuto.",
    "rate_limited": "Demasiados intentos. Espera un poco y vuelve a intentarlo.",
    "api_busy": "La API de blockchain está ocupada. Vuelve a intentarlo en un minuto.",
    "aml_risk": "El pago requiere una revisión de seguridad manual. Contacta con soporte para resolverlo.",
    "aml_review": "El pago está en revisión de seguridad manual; el acceso se activará tras la revisión.",
    "unavailable": "La verificación automática no está disponible temporalmente. No vuelvas a pagar; guarda el hash y contacta con soporte.",
    "plans": {
      "hotel24": "Revisión de hotel · 24 horas — empieza con el primer escaneo real",
      "lifetime": "PRO para siempre · acceso permanente"
    }
  },
  "fr": {
    "verify": "Vérifier le paiement",
    "invalidHash": "Saisissez le hash de transaction de 64 caractères de votre transfert USDT TRC20.",
    "checking": "Vérification de la transaction sur TRON…",
    "hotelReady": "Paiement confirmé. Ouvrez l’app ; les 24 heures commencent au premier scan réel.",
    "lifetimeReady": "Paiement confirmé. Ouvrez l’app pour activer PRO à vie.",
    "open": "Ouvrir l’app →",
    "not_found": "Transaction introuvable pour le moment. Attendez 1 à 2 minutes après le transfert et réessayez.",
    "below": "Le portefeuille doit recevoir au moins {amount} USDT pour l’offre choisie.",
    "bad_plan": "Offre inconnue. Choisissez l’une des options affichées.",
    "session_required": "Actualisez cette page et réessayez pour associer la licence à ce navigateur.",
    "wrong_recipient": "Le transfert a été envoyé à une mauvaise adresse.",
    "wrong_token": "Le jeton transféré n’est pas l’USDT officiel sur TRC20.",
    "already_used": "Ce hash de transaction a déjà été utilisé.",
    "processing": "Ce paiement est déjà en cours de vérification. Réessayez dans une minute.",
    "rate_limited": "Trop de tentatives. Attendez un peu puis réessayez.",
    "api_busy": "L’API blockchain est occupée. Réessayez dans une minute.",
    "aml_risk": "Le paiement nécessite un examen de sécurité manuel. Contactez l’assistance pour le résoudre.",
    "aml_review": "Le paiement fait l’objet d’un examen manuel ; l’accès sera activé après celui-ci.",
    "unavailable": "La vérification automatique est temporairement indisponible. Ne payez pas à nouveau ; gardez le hash et contactez l’assistance.",
    "plans": {
      "hotel24": "Inspection d’hôtel · 24 heures — démarre au premier scan réel",
      "lifetime": "PRO à vie · accès permanent"
    }
  },
  "hi": {
    "verify": "भुगतान जाँचें",
    "invalidHash": "अपने USDT TRC20 ट्रांसफ़र इतिहास से 64-अक्षर का ट्रांज़ैक्शन हैश दर्ज करें।",
    "checking": "TRON ब्लॉकचेन पर लेनदेन जाँचा जा रहा है…",
    "hotelReady": "भुगतान की पुष्टि हुई। ऐप खोलें; 24 घंटे पहली वास्तविक स्कैन से शुरू होंगे।",
    "lifetimeReady": "भुगतान की पुष्टि हुई। PRO हमेशा के लिए सक्रिय करने हेतु ऐप खोलें।",
    "open": "ऐप खोलें →",
    "not_found": "लेनदेन अभी नहीं मिला। ट्रांसफ़र के 1–2 मिनट बाद फिर कोशिश करें।",
    "below": "चुनी योजना के लिए वॉलेट में कम-से-कम {amount} USDT पहुँचना चाहिए।",
    "bad_plan": "अज्ञात योजना। दिखाई गई योजनाओं में से चुनें।",
    "session_required": "इस ब्राउज़र से लाइसेंस जोड़ने के लिए पेज रीफ़्रेश करके फिर कोशिश करें।",
    "wrong_recipient": "ट्रांसफ़र गलत पते पर भेजा गया।",
    "wrong_token": "ट्रांसफ़र आधिकारिक TRC20 USDT टोकन नहीं था।",
    "already_used": "यह ट्रांज़ैक्शन हैश पहले ही इस्तेमाल हो चुका है।",
    "processing": "इस भुगतान की जाँच पहले से हो रही है। एक मिनट बाद फिर कोशिश करें।",
    "rate_limited": "बहुत अधिक प्रयास हुए। थोड़ी देर बाद फिर कोशिश करें।",
    "api_busy": "ब्लॉकचेन API व्यस्त है। एक मिनट बाद फिर कोशिश करें।",
    "aml_risk": "भुगतान के लिए मैन्युअल सुरक्षा समीक्षा चाहिए। समाधान हेतु सहायता से संपर्क करें।",
    "aml_review": "भुगतान मैन्युअल सुरक्षा समीक्षा में है; समीक्षा के बाद पहुँच जारी होगी।",
    "unavailable": "स्वचालित जाँच अस्थायी रूप से उपलब्ध नहीं है। दोबारा भुगतान न करें; हैश सुरक्षित रखें और सहायता से संपर्क करें।",
    "plans": {
      "hotel24": "होटल जाँच · 24 घंटे — पहली वास्तविक स्कैन पर शुरू",
      "lifetime": "PRO हमेशा के लिए · स्थायी पहुँच"
    }
  },
  "id": {
    "verify": "Verifikasi pembayaran",
    "invalidHash": "Masukkan hash transaksi 64 karakter dari riwayat transfer USDT TRC20 Anda.",
    "checking": "Memeriksa transaksi di blockchain TRON…",
    "hotelReady": "Pembayaran dikonfirmasi. Buka aplikasi; 24 jam dimulai pada pemindaian nyata pertama.",
    "lifetimeReady": "Pembayaran dikonfirmasi. Buka aplikasi untuk mengaktifkan PRO Selamanya.",
    "open": "Buka aplikasi →",
    "not_found": "Transaksi belum ditemukan. Tunggu 1–2 menit setelah transfer lalu coba lagi.",
    "below": "Paket yang dipilih memerlukan minimal {amount} USDT diterima dompet.",
    "bad_plan": "Paket tidak dikenal. Pilih salah satu opsi yang tersedia.",
    "session_required": "Muat ulang halaman dan coba lagi agar lisensi terhubung ke browser ini.",
    "wrong_recipient": "Transfer dikirim ke alamat yang salah.",
    "wrong_token": "Token yang dikirim bukan USDT resmi di jaringan TRC20.",
    "already_used": "Hash transaksi ini sudah pernah ditukarkan.",
    "processing": "Pembayaran ini sedang diperiksa. Coba lagi dalam satu menit.",
    "rate_limited": "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.",
    "api_busy": "API blockchain sedang sibuk. Coba lagi dalam satu menit.",
    "aml_risk": "Pembayaran memerlukan tinjauan keamanan manual. Hubungi dukungan untuk penyelesaian.",
    "aml_review": "Pembayaran sedang ditinjau secara manual; akses akan diberikan setelah pemeriksaan.",
    "unavailable": "Verifikasi otomatis sementara tidak tersedia. Jangan mengirim pembayaran lagi; simpan hash dan hubungi dukungan.",
    "plans": {
      "hotel24": "Pemeriksaan hotel · 24 jam — mulai saat pemindaian nyata pertama",
      "lifetime": "PRO Selamanya · akses permanen"
    }
  },
  "it": {
    "verify": "Verifica pagamento",
    "invalidHash": "Inserisci l’hash di transazione di 64 caratteri del trasferimento USDT TRC20.",
    "checking": "Verifica della transazione sulla rete TRON…",
    "hotelReady": "Pagamento confermato. Apri l’app; le 24 ore iniziano alla prima scansione reale.",
    "lifetimeReady": "Pagamento confermato. Apri l’app per attivare PRO per sempre.",
    "open": "Apri l’app →",
    "not_found": "Transazione non ancora trovata. Attendi 1–2 minuti dal trasferimento e riprova.",
    "below": "Il wallet deve ricevere almeno {amount} USDT per il piano scelto.",
    "bad_plan": "Piano sconosciuto. Scegli una delle opzioni mostrate.",
    "session_required": "Aggiorna la pagina e riprova per associare la licenza a questo browser.",
    "wrong_recipient": "Il trasferimento è stato inviato a un indirizzo errato.",
    "wrong_token": "Il token trasferito non è l’USDT ufficiale su TRC20.",
    "already_used": "Questo hash di transazione è già stato riscattato.",
    "processing": "Questo pagamento è già in verifica. Riprova tra un minuto.",
    "rate_limited": "Troppi tentativi. Attendi un po’ e riprova.",
    "api_busy": "L’API blockchain è occupata. Riprova tra un minuto.",
    "aml_risk": "Il pagamento richiede una revisione di sicurezza manuale. Contatta l’assistenza per risolvere.",
    "aml_review": "Il pagamento è in revisione manuale; l’accesso sarà attivato al termine.",
    "unavailable": "La verifica automatica è temporaneamente non disponibile. Non pagare di nuovo; conserva l’hash e contatta l’assistenza.",
    "plans": {
      "hotel24": "Controllo hotel · 24 ore — inizia alla prima scansione reale",
      "lifetime": "PRO per sempre · accesso permanente"
    }
  },
  "pt": {
    "verify": "Verificar pagamento",
    "invalidHash": "Insira o hash de transação de 64 caracteres do seu envio USDT TRC20.",
    "checking": "Verificando a transação na rede TRON…",
    "hotelReady": "Pagamento confirmado. Abra o app; as 24 horas começam na primeira varredura real.",
    "lifetimeReady": "Pagamento confirmado. Abra o app para ativar o PRO para sempre.",
    "open": "Abrir o app →",
    "not_found": "Transação ainda não encontrada. Aguarde 1–2 minutos após o envio e tente novamente.",
    "below": "O plano escolhido exige que a carteira receba pelo menos {amount} USDT.",
    "bad_plan": "Plano desconhecido. Escolha uma das opções exibidas.",
    "session_required": "Atualize a página e tente novamente para vincular a licença a este navegador.",
    "wrong_recipient": "A transferência foi enviada para o endereço errado.",
    "wrong_token": "O token transferido não é o USDT oficial na rede TRC20.",
    "already_used": "Este hash de transação já foi resgatado.",
    "processing": "Este pagamento já está sendo verificado. Tente novamente em um minuto.",
    "rate_limited": "Muitas tentativas. Aguarde um pouco e tente novamente.",
    "api_busy": "A API da blockchain está ocupada. Tente novamente em um minuto.",
    "aml_risk": "O pagamento precisa de uma análise de segurança manual. Fale com o suporte para resolver.",
    "aml_review": "O pagamento está em análise manual; o acesso será liberado após a revisão.",
    "unavailable": "A verificação automática está temporariamente indisponível. Não pague de novo; guarde o hash e fale com o suporte.",
    "plans": {
      "hotel24": "Verificação de hotel · 24 horas — começa na primeira varredura real",
      "lifetime": "PRO para sempre · acesso permanente"
    }
  },
  "th": {
    "verify": "ตรวจสอบการชำระเงิน",
    "invalidHash": "กรอกแฮชธุรกรรม 64 ตัวอักษรจากประวัติการโอน USDT TRC20",
    "checking": "กำลังตรวจสอบธุรกรรมบนเครือข่าย TRON…",
    "hotelReady": "ยืนยันการชำระเงินแล้ว เปิดแอป; 24 ชั่วโมงจะเริ่มเมื่อสแกนจริงครั้งแรก",
    "lifetimeReady": "ยืนยันการชำระเงินแล้ว เปิดแอปเพื่อเปิดใช้ PRO ตลอดชีพ",
    "open": "เปิดแอป →",
    "not_found": "ยังไม่พบธุรกรรม รอ 1–2 นาทีหลังโอนแล้วลองอีกครั้ง",
    "below": "แพ็กเกจที่เลือกต้องได้รับเงินเข้ากระเป๋าอย่างน้อย {amount} USDT",
    "bad_plan": "ไม่รู้จักแพ็กเกจ โปรดเลือกจากตัวเลือกที่แสดง",
    "session_required": "รีเฟรชหน้านี้แล้วลองอีกครั้งเพื่อผูกสิทธิ์กับเบราว์เซอร์นี้",
    "wrong_recipient": "โอนไปยังที่อยู่ผิด",
    "wrong_token": "โทเคนที่โอนไม่ใช่ USDT TRC20 อย่างเป็นทางการ",
    "already_used": "แฮชธุรกรรมนี้ถูกใช้แลกสิทธิ์แล้ว",
    "processing": "กำลังตรวจสอบการชำระเงินนี้อยู่ ลองอีกครั้งในหนึ่งนาที",
    "rate_limited": "ลองหลายครั้งเกินไป รอสักครู่แล้วลองอีกครั้ง",
    "api_busy": "API บล็อกเชนไม่ว่าง ลองอีกครั้งในหนึ่งนาที",
    "aml_risk": "การชำระเงินต้องผ่านการตรวจสอบความปลอดภัยด้วยคน โปรดติดต่อฝ่ายช่วยเหลือ",
    "aml_review": "การชำระเงินอยู่ระหว่างตรวจสอบด้วยคน จะเปิดสิทธิ์หลังการตรวจสอบ",
    "unavailable": "การตรวจสอบอัตโนมัติใช้งานไม่ได้ชั่วคราว อย่าโอนซ้ำ เก็บแฮชไว้แล้วติดต่อฝ่ายช่วยเหลือ",
    "plans": {
      "hotel24": "ตรวจห้องพัก · 24 ชั่วโมง — เริ่มเมื่อสแกนจริงครั้งแรก",
      "lifetime": "PRO ตลอดชีพ · ใช้งานถาวร"
    }
  },
  "tr": {
    "verify": "Ödemeyi doğrula",
    "invalidHash": "USDT TRC20 transfer geçmişinizdeki 64 karakterlik işlem hash’ini girin.",
    "checking": "TRON blokzincirindeki işlem doğrulanıyor…",
    "hotelReady": "Ödeme onaylandı. Uygulamayı açın; 24 saat ilk gerçek taramada başlar.",
    "lifetimeReady": "Ödeme onaylandı. PRO Kalıcı’yı etkinleştirmek için uygulamayı açın.",
    "open": "Uygulamayı aç →",
    "not_found": "İşlem henüz bulunamadı. Transferden 1–2 dakika sonra tekrar deneyin.",
    "below": "Seçilen plan için cüzdana en az {amount} USDT ulaşmalıdır.",
    "bad_plan": "Bilinmeyen plan. Gösterilen seçeneklerden birini seçin.",
    "session_required": "Lisansı bu tarayıcıya bağlamak için sayfayı yenileyip tekrar deneyin.",
    "wrong_recipient": "Transfer yanlış adrese gönderildi.",
    "wrong_token": "Gönderilen token, resmi TRC20 USDT değil.",
    "already_used": "Bu işlem hash’i daha önce kullanıldı.",
    "processing": "Bu ödeme zaten kontrol ediliyor. Bir dakika sonra tekrar deneyin.",
    "rate_limited": "Çok fazla deneme yapıldı. Biraz bekleyip tekrar deneyin.",
    "api_busy": "Blokzincir API’si meşgul. Bir dakika sonra tekrar deneyin.",
    "aml_risk": "Ödeme için manuel güvenlik incelemesi gerekiyor. Çözüm için destek ekibiyle iletişime geçin.",
    "aml_review": "Ödeme manuel olarak inceleniyor; erişim inceleme sonrasında verilecek.",
    "unavailable": "Otomatik doğrulama geçici olarak kullanılamıyor. Yeniden ödeme yapmayın; hash’i saklayıp desteğe ulaşın.",
    "plans": {
      "hotel24": "Otel kontrolü · 24 saat — ilk gerçek taramada başlar",
      "lifetime": "PRO Kalıcı · kalıcı erişim"
    }
  },
  "vi": {
    "verify": "Xác minh thanh toán",
    "invalidHash": "Nhập mã hash giao dịch 64 ký tự từ lịch sử chuyển USDT TRC20.",
    "checking": "Đang kiểm tra giao dịch trên mạng TRON…",
    "hotelReady": "Đã xác nhận thanh toán. Mở ứng dụng; 24 giờ bắt đầu từ lần quét thực tế đầu tiên.",
    "lifetimeReady": "Đã xác nhận thanh toán. Mở ứng dụng để kích hoạt PRO vĩnh viễn.",
    "open": "Mở ứng dụng →",
    "not_found": "Chưa tìm thấy giao dịch. Đợi 1–2 phút sau khi chuyển rồi thử lại.",
    "below": "Gói đã chọn cần ví nhận ít nhất {amount} USDT.",
    "bad_plan": "Gói không xác định. Hãy chọn một tùy chọn đang hiển thị.",
    "session_required": "Tải lại trang rồi thử lại để liên kết giấy phép với trình duyệt này.",
    "wrong_recipient": "Bạn đã chuyển đến sai địa chỉ.",
    "wrong_token": "Token được chuyển không phải USDT TRC20 chính thức.",
    "already_used": "Mã hash giao dịch này đã được sử dụng.",
    "processing": "Giao dịch này đang được kiểm tra. Hãy thử lại sau một phút.",
    "rate_limited": "Quá nhiều lần thử. Đợi một lúc rồi thử lại.",
    "api_busy": "API blockchain đang bận. Hãy thử lại sau một phút.",
    "aml_risk": "Thanh toán cần được xem xét bảo mật thủ công. Hãy liên hệ hỗ trợ để xử lý.",
    "aml_review": "Thanh toán đang được xem xét thủ công; quyền truy cập sẽ được cấp sau khi duyệt.",
    "unavailable": "Xác minh tự động tạm thời không khả dụng. Đừng chuyển tiền lần nữa; hãy lưu hash và liên hệ hỗ trợ.",
    "plans": {
      "hotel24": "Kiểm tra khách sạn · 24 giờ — bắt đầu từ lần quét thực tế đầu tiên",
      "lifetime": "PRO vĩnh viễn · quyền truy cập lâu dài"
    }
  }
};
  Object.keys(EXTRA).forEach(function (k) { T[k] = Object.assign({}, T.en, EXTRA[k]); });
  var t = T[lang] || T.en;
  var buttons = Array.prototype.slice.call(document.querySelectorAll('.plan-choice[data-plan]'));
  var price = document.getElementById('price');
  var amount = document.getElementById('payAmount');
  var summary = document.getElementById('planSummary');
  var verify = document.getElementById('btnVerify');
  var message = document.getElementById('vmsg');
  var hashInput = document.getElementById('txHash');
  if (!verify || !message || !hashInput) return;
  var prices = { hotel24: '1.99', lifetime: '5.99' };
  var params = new URLSearchParams(location.search);
  var selected = params.get('plan') === 'hotel24' ? 'hotel24' : 'lifetime';
  function choose(id, updateUrl) {
    selected = prices[id] ? id : 'lifetime';
    buttons.forEach(function (b) {
      var active = b.dataset.plan === selected;
      b.classList.toggle('selected', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (price) price.innerHTML = prices[selected] + ' <small>USDT</small>';
    if (amount) amount.textContent = prices[selected] + ' USDT';
    if (summary) summary.textContent = t.plans[selected];
    verify.dataset.plan = selected;
    verify.textContent = t.verify;
    if (updateUrl) {
      var u = new URL(location.href);
      u.searchParams.set('plan', selected);
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
  }
  buttons.forEach(function (b) { b.addEventListener('click', function () { choose(b.dataset.plan, true); }); });
  choose(selected, false);
  verify.onclick = async function () {
    var hash = hashInput.value.trim();
    if (!/^[0-9a-f]{64}$/i.test(hash)) { message.style.color = '#ff8080'; message.textContent = t.invalidHash; return; }
    message.style.color = '#93a3b5'; message.textContent = t.checking;
    try {
      var query = '?hash=' + encodeURIComponent(hash) + '&plan=' + encodeURIComponent(selected);
      var response = await fetch((window.AKP_API || '') + '/api/verify' + query, {
        headers: { 'X-AKP-Session': window.AKP_SID || '' }
      });
      var result = await response.json();
      if (result.ok) {
        var plan = result.plan || selected;
        var appUrl = '../';
        try {
          if (result.code) localStorage.setItem('akp_code', result.code);
          if (result.codeToken) { localStorage.setItem('akp_token', result.codeToken); appUrl = '../?code=' + encodeURIComponent(result.codeToken); }
        } catch (_) {}
        message.style.color = '#38d16a';
        message.textContent = plan === 'hotel24' ? t.hotelReady + ' ' : t.lifetimeReady + ' ';
        var link = document.createElement('a');
        link.href = appUrl; link.textContent = t.open;
        link.style.cssText = 'display:inline-block;margin-top:10px;padding:11px 16px;background:#38d16a;color:#06120a;font-weight:700;border-radius:9px;text-decoration:none';
        message.appendChild(document.createElement('br')); message.appendChild(link);
        return;
      }
      var map = {
        not_found: t.not_found, below_price: t.below.replace('{amount}', String(result.required || prices[selected])),
        bad_plan: t.bad_plan, session_required: t.session_required, wrong_recipient: t.wrong_recipient,
        wrong_token: t.wrong_token, already_used: t.already_used, processing: t.processing,
        rate_limited: t.rate_limited, api_busy: t.api_busy, aml_risk: t.aml_risk, aml_review: t.aml_review,
        bad_hash: t.invalidHash, api_error: t.unavailable, token_error: t.unavailable
      };
      message.style.color = '#ff8080'; message.textContent = map[result.reason] || ('Unable to verify: ' + (result.reason || 'error'));
    } catch (_) {
      message.style.color = '#ff8080'; message.textContent = t.unavailable;
    }
  };
})();
