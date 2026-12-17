import 'package:flutter/foundation.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:easy_localization/easy_localization.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import '../preview/design_preview.dart';
import '../screens/login_screen.dart';
import '../services/premium_service.dart';
import '../services/premium_session.dart';

/// Show account access without invoking the store.
Future<bool> openPremiumPaywall(BuildContext context, {bool serverDenied = false, bool statusChecked = false}) async {
  if (DesignPreview.enabled) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('design_preview_action'.tr())),
    );
    return false;
  }

  var user = FirebaseAuth.instance.currentUser;
  if (user == null || user.isAnonymous) {
    statusChecked = false;
    serverDenied = false;
    await Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => const LoginScreen(returnToPreviousOnSuccess: true),
    ));
    if (!context.mounted) return false;
    user = FirebaseAuth.instance.currentUser;
    if (user == null || user.isAnonymous) return false;
  }

  try {
    final uid = user.uid;
    final email = user.email;
    if (!serverDenied && !statusChecked && await PremiumService.refreshStatus()) {
      return true;
    }
    if (!context.mounted || FirebaseAuth.instance.currentUser?.uid != uid) {
      return false;
    }
    final ky = context.locale.languageCode == 'ky';
    final retry = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) => SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.workspace_premium_rounded,
                size: 44, color: Color(0xFFBD821D)),
            const SizedBox(height: 12),
            Text('KyrgyzTest Premium', style: Theme.of(sheet).textTheme.titleLarge),
            const SizedBox(height: 14),
            Text(ky
                ? 'Бул аккаунтта Premium активдүү эмес. Видеосабактар жана «Жазуу» бөлүмүндөгү жасалма интеллект менен текшерүү үчүн Premium керек.'
                : 'На этом аккаунте Premium не активен. Он нужен для видеоуроков и ИИ-проверки в разделе «Жазуу».',
                textAlign: TextAlign.center),
            const SizedBox(height: 12),
            Text(ky ? 'Төлөгөн болсоңуз, аккаунтуңузду текшериңиз:'
                    : 'Уже оплатили? Проверьте, с каким аккаунтом вы вошли:'),
            Text(email ?? '', style: const TextStyle(fontWeight: FontWeight.bold)),
            const SizedBox(height: 18),
            if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android &&
                const bool.fromEnvironment('DIRECT_FINIK')) ...[
              _FinikButton(uid: uid, ky: ky),
              const SizedBox(height: 10),
            ],
            OutlinedButton.icon(
              onPressed: () => Navigator.pop(sheet, true),
              icon: const Icon(Icons.refresh),
              label: Text(ky ? 'Кирүү укугун текшерүү' : 'Проверить доступ')),
            TextButton(onPressed: () => Navigator.pop(sheet, false),
              child: Text(ky ? 'Жабуу' : 'Закрыть')),
          ]),
        ),
      ),
    );
    if (retry != true || !context.mounted ||
        FirebaseAuth.instance.currentUser?.uid != uid) {
      return false;
    }
    final active = await PremiumService.refreshStatus(forceRefresh: true);
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text((active ? 'premium_active' : 'premium_inactive').tr())));
    }
    return active;
  } catch (error) {
    if (context.mounted) showPremiumError(context, error);
    return false;
  }
}

void showPremiumError(BuildContext context, Object error) {
  if (error is FirebaseFunctionsException) {
    debugPrint('Premium status: ${error.code}');
    final ky = context.locale.languageCode == 'ky';
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ky
        ? 'Premium абалын текшерүү мүмкүн болгон жок. Кайра аракет кылыңыз.'
        : 'Не удалось проверить статус Premium. Попробуйте ещё раз.')));
    return;
  }
  final key = switch (error) {
    PremiumSignInRequiredException() => 'premium_sign_in_required',
    PremiumAccountChangedException() => 'premium_account_changed',
    PremiumProductsUnavailableException() => 'premium_products_unavailable',
    PremiumBusyException() => 'premium_busy',
    PremiumAccessMismatchException() => 'premium_access_mismatch',
    _ => 'premium_unavailable',
  };
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(key.tr())));
}


class _FinikButton extends StatefulWidget {
  const _FinikButton({required this.uid, required this.ky});
  final String uid;
  final bool ky;

  @override
  State<_FinikButton> createState() => _FinikButtonState();
}

class _FinikButtonState extends State<_FinikButton> {
  int? price;
  bool loading = true;
  bool failed = false;
  bool opened = false;

  @override
  void initState() {
    super.initState();
    PremiumService.premiumStatus.addListener(_onAccess);
    _quote();
  }

  void _onAccess() {
    if (!current || !PremiumService.premiumStatus.value) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !current || !PremiumService.premiumStatus.value) return;
      if (ModalRoute.of(context)?.isCurrent == true) {
        Navigator.pop(context, true);
      }
    });
    WidgetsBinding.instance.scheduleFrame();
  }

  @override
  void dispose() {
    PremiumService.premiumStatus.removeListener(_onAccess);
    super.dispose();
  }

  bool get current => mounted && FirebaseAuth.instance.currentUser?.uid == widget.uid;

  Future<void> _quote() async {
    try {
      final result = await FirebaseFunctions.instance.httpsCallable('getFinikQuote').call();
      if (!current || result.data['uid'] != widget.uid) return;
      final value = result.data['price'];
      if (value != null && (value is! int || value <= 0)) {
        throw const FormatException();
      }
      setState(() {
        price = value as int?;
        loading = false;
        failed = false;
      });
    } catch (_) {
      if (mounted) setState(() { loading = false; failed = true; });
    }
  }

  Future<void> _pay() async {
    if (!current || loading || price == null) return;
    setState(() { loading = true; failed = false; });
    try {
      final active = await PremiumService.refreshStatus(forceRefresh: true);
      if (!mounted || !current) return;
      if (active) return;
      final result = await FirebaseFunctions.instance
          .httpsCallable('createFinikPayment').call({
        'expectedPrice': price, 'expectedUid': widget.uid,
        'lang': widget.ky ? 'ky' : 'ru',
      });
      if (!current) return;
      final uri = Uri.parse(result.data['url'] as String);
      if (uri.scheme != 'https' || uri.userInfo.isNotEmpty || uri.port != 443 ||
          !RegExp(r'(^|[.])(finik|averspay)[.]kg$').hasMatch(uri.host)) {
        throw const FormatException();
      }
      if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
        throw StateError('Finik');
      }
      if (mounted) setState(() => opened = true);
    } catch (_) {
      if (mounted) setState(() => failed = true);
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ky = widget.ky;
    if (loading) return const LinearProgressIndicator();
    if (opened) {
      return Text(ky ? 'Төлөгөндөн кийин кирүү укугун текшериңиз.'
          : 'После оплаты нажмите «Проверить доступ».');
    }
    if (failed) {
      return TextButton(onPressed: () {
        setState(() => loading = true);
        _quote();
      }, child: Text(ky ? 'Бааны кайра текшерүү' : 'Оплата недоступна. Обновить цену'));
    }
    if (price == null) {
      return Text(ky ? 'Бул аккаунт үчүн төлөм азыр жеткиликсиз.'
          : 'Оплата для этого аккаунта пока недоступна.');
    }
    return Column(mainAxisSize: MainAxisSize.min, children: [
      Text(ky ? '30 күнгө · Автоматтык узартуу жок' : '30 дней · Без автопродления'),
      const SizedBox(height: 8),
      FilledButton.icon(onPressed: _pay, icon: const Icon(Icons.open_in_new),
        label: Text(ky ? 'Finik аркылуу төлөө · $price сом'
            : 'Оплатить через Finik · $price сом')),
    ]);
  }
}
