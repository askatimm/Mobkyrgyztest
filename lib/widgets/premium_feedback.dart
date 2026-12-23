import 'dart:ui' as ui;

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
            PremiumWebsiteInfo(ky: ky),
            const SizedBox(height: 18),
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


String finikDate(int ms) {
  final d = DateTime.fromMillisecondsSinceEpoch(ms);
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(d.day)}.${two(d.month)}.${d.year} ${two(d.hour)}:${two(d.minute)}';
}

Future<bool> showEmailVerification(BuildContext context, User user, bool ky) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (_) => _VerifyEmail(uid: user.uid, email: user.email ?? '', ky: ky),
  );
  return result == true;
}

class _VerifyEmail extends StatefulWidget {
  const _VerifyEmail({required this.uid, required this.email, required this.ky});
  final String uid;
  final String email;
  final bool ky;

  @override
  State<_VerifyEmail> createState() => _VerifyEmailState();
}

class _VerifyEmailState extends State<_VerifyEmail> {
  bool busy = false;
  String message = '';

  Future<void> _run({required bool send}) async {
    if (busy) return;
    setState(() => busy = true);
    final ky = widget.ky;
    try {
      final auth = FirebaseAuth.instance;
      final user = auth.currentUser;
      if (user == null || user.uid != widget.uid) {
        throw StateError('Account changed');
      }
      await user.reload();
      final fresh = auth.currentUser;
      if (!mounted) return;
      if (fresh == null || fresh.uid != widget.uid || fresh.email != widget.email) {
        Navigator.pop(context, false);
        return;
      }
      if (fresh.emailVerified) {
        await fresh.getIdToken(true);
        if (mounted) Navigator.pop(context, auth.currentUser?.uid == widget.uid);
        return;
      }
      if (send) {
        await fresh.sendEmailVerification();
        message = ky ? 'Кат жөнөтүлдү. «Спам» папкасын да текшериңиз.'
            : 'Письмо отправлено. Проверьте также папку «Спам».';
      } else {
        message = ky ? 'Почта азырынча ырастала элек.' : 'Почта пока не подтверждена.';
      }
    } catch (_) {
      message = ky ? 'Кийинчерээк кайра аракет кылыңыз.' : 'Попробуйте ещё раз позже.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ky = widget.ky;
    return AlertDialog(
      scrollable: true,
      title: Text(ky ? 'Почтаңызды ырастаңыз' : 'Подтвердите почту'),
      content: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(widget.email),
          const SizedBox(height: 12),
          Text(ky ? 'Каттагы шилтемени ачып, бул жерге кайтыңыз.'
              : 'Откройте ссылку из письма и вернитесь сюда.'),
          if (message.isNotEmpty) Text(message),
          if (busy) const LinearProgressIndicator(),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false),
          child: Text(ky ? 'Жабуу' : 'Закрыть')),
        TextButton(onPressed: busy ? null : () => _run(send: true),
          child: Text(ky ? 'Кат жөнөтүү' : 'Отправить письмо')),
        FilledButton(onPressed: busy ? null : () => _run(send: false),
          child: Text(ky ? 'Текшерүү' : 'Проверить')),
      ],
    );
  }
}

class PremiumWebsiteInfo extends StatefulWidget {
  const PremiumWebsiteInfo({super.key, required this.ky});

  final bool ky;

  @override
  State<PremiumWebsiteInfo> createState() => _PremiumWebsiteInfoState();
}

class _PremiumWebsiteInfoState extends State<PremiumWebsiteInfo> {
  late final Stream<String?> _provider =
      FirebaseAuth.instance.idTokenChanges().asyncMap<String?>((user) async {
    if (user == null) return null;
    final token = await user.getIdTokenResult();
    if (user.uid != FirebaseAuth.instance.currentUser?.uid) return null;
    return token.signInProvider;
  });

  @override
  Widget build(BuildContext context) {
    final ky = widget.ky;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          ky ? 'Premium кызматын 30 күнгө бул сайттан сатып алсаңыз болот:'
              : 'Оформить Premium на 30 дней можно на сайте:',
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 4),
        const Text(
          'tilplus.web.app',
          textDirection: ui.TextDirection.ltr,
          style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700),
        ),
        StreamBuilder<String?>(
          stream: _provider,
          builder: (context, snapshot) {
            if (!snapshot.hasData || snapshot.data == 'google.com') {
              return const SizedBox.shrink();
            }
            return Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                ky ? 'Колдонмого жана сайтка бир эле Google аккаунту менен кириңиз.'
                    : 'Войдите в приложение и на сайт через один Google-аккаунт.',
                textAlign: TextAlign.center,
              ),
            );
          },
        ),
      ],
    );
  }
}
