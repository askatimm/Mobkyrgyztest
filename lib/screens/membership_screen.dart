import 'package:easy_localization/easy_localization.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../config/legal_config.dart';
import '../preview/design_preview.dart';
import '../services/premium_service.dart';
import '../widgets/premium_feedback.dart';
import '../widgets/video_design.dart';
import 'login_screen.dart';

class MembershipScreen extends StatefulWidget {
  const MembershipScreen({super.key});

  @override
  State<MembershipScreen> createState() => _MembershipScreenState();
}

class _MembershipScreenState extends State<MembershipScreen>
    with WidgetsBindingObserver {
  bool _busy = false;
  bool _statusUnavailable = false;

  bool get _signedIn => !DesignPreview.enabled &&
      FirebaseAuth.instance.currentUser != null &&
      !FirebaseAuth.instance.currentUser!.isAnonymous;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (!DesignPreview.enabled) _refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && !_busy && !DesignPreview.enabled) {
      _refresh();
    }
  }

  Future<void> _refresh() async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await PremiumService.refreshStatus(forceRefresh: true);
      if (mounted) setState(() => _statusUnavailable = false);
    } catch (_) {
      if (mounted) setState(() => _statusUnavailable = _signedIn);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _billing({bool restore = false}) async {
    if (_busy) return;
    if (DesignPreview.enabled) {
      _notice('design_preview_action');
      return;
    }
    if (!_signedIn) {
      await Navigator.of(context).push(MaterialPageRoute<void>(
        builder: (_) => const LoginScreen(),
      ));
      if (mounted) await _refresh();
      return;
    }
    setState(() => _busy = true);
    try {
      final bool active;
      if (restore) {
        active = await PremiumService.restorePurchases();
      } else {
        active = await openPremiumPaywall(context);
      }
      if (!mounted) return;
      setState(() => _statusUnavailable = false);
      if (restore) _notice(active ? 'premium_restored' : 'premium_no_purchases');

    } catch (error) {
      if (mounted) showPremiumError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _notice(String key) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(key.tr())));
  }

  Future<void> _openUrl(Uri? uri) async {
    if (DesignPreview.enabled) { _notice('design_preview_action'); return; }
    try {
      if (uri == null || !await launchUrl(uri, mode: LaunchMode.externalApplication)) {
        if (mounted) _notice('legal_link_unavailable');
      }
    } catch (_) {
      if (mounted) _notice('legal_link_unavailable');
    }
  }

  @override
  Widget build(BuildContext context) {
    final ky = context.locale.languageCode == 'ky';
    final direct = PremiumService.directFinik && !DesignPreview.enabled;
    return Scaffold(
      backgroundColor: const Color(0xFFF5F7FA),
      appBar: AppBar(
        backgroundColor: const Color(0xFFF5F7FA),
        foregroundColor: LearningColors.ink,
        scrolledUnderElevation: 0,
        centerTitle: true,
        title: Text('premium_membership'.tr(),
          style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w600)),
      ),
      body: SafeArea(child: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 620),
          child: ValueListenableBuilder<bool>(
            valueListenable: PremiumService.premiumStatus,
            builder: (context, active, _) => ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
              children: [
                if (DesignPreview.enabled) ...[
                  const DesignPreviewNotice(), const SizedBox(height: 16),
                ],
                ClipRRect(
                  borderRadius: BorderRadius.circular(20),
                  child: CustomPaint(
                    painter: const _Ridges(),
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(20, 20, 20, 48),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        const Row(children: [
                          Icon(Icons.workspace_premium_outlined, color: Color(0xFFE9D2A0), size: 20),
                          SizedBox(width: 6),
                          Text('PREMIUM', style: TextStyle(color: Color(0xFFE9D2A0),
                              letterSpacing: 1.6, fontSize: 12, fontWeight: FontWeight.w700)),
                        ]),
                        const SizedBox(height: 12),
                        Text('premium_membership_title'.tr(), style: const TextStyle(
                          fontSize: 23, height: 1.22, color: Colors.white,
                          fontWeight: FontWeight.w700)),
                      ]),
                    ),
                  ),
                ),
                const SizedBox(height: 14),
                ValueListenableBuilder(
                  valueListenable: PremiumService.details,
                  builder: (context, status, _) {
                    final valid = !_busy && !_statusUnavailable && active;
                    final until = valid && status?.active == true ? status?.until : null;
                    final email = _signedIn ? FirebaseAuth.instance.currentUser?.email : null;
                    final days = until == null ? 0 :
                        ((until - DateTime.now().millisecondsSinceEpoch) /
                          Duration.millisecondsPerDay).ceil().clamp(0, 1000000);
                    return _panel([
                      Row(children: [
                        Icon(valid ? Icons.check_circle_rounded : Icons.account_circle_outlined,
                          size: 23, color: valid ? const Color(0xFF26735F) : LearningColors.muted),
                        const SizedBox(width: 9),
                        Expanded(child: Text((_busy ? 'premium_checking' : _statusUnavailable
                            ? 'premium_status_unavailable' : active
                            ? 'premium_active' : 'premium_inactive').tr(),
                          style: const TextStyle(fontWeight: FontWeight.w700,
                            fontSize: 17, color: LearningColors.ink))),
                      ]),
                      if (email != null)
                        Padding(padding: const EdgeInsets.only(top: 4, left: 32),
                          child: Text(email, style: const TextStyle(color: LearningColors.muted))),
                      if (until != null) ...[
                        const Divider(height: 26, color: Color(0xFFE6EBEF)),
                        _line(Icons.event_outlined, ky ? 'Аяктоо күнү' : 'Действует до',
                            finikDate(until)),
                        const SizedBox(height: 10),
                        _line(Icons.schedule_rounded, ky ? 'Калды' : 'Осталось дней',
                            ky ? '$days күн' : '$days'),
                      ],
                    ]);
                  },
                ),
                const SizedBox(height: 20),
                Text(ky ? 'Premium мүмкүнчүлүктөрү' : 'Что входит в Premium',
                  style: const TextStyle(color: LearningColors.ink, fontSize: 17,
                    fontWeight: FontWeight.w700)),
                const SizedBox(height: 10),
                _panel([
                  _line(Icons.play_circle_outline_rounded, ky ? 'Видеосабактар' : 'Видеоуроки', 'A1–C1'),
                  const SizedBox(height: 13),
                  _line(Icons.edit_outlined, ky ? 'Эссени ЖИ менен текшерүү' : 'Проверка эссе с ИИ', 'B2 / C1'),
                  const SizedBox(height: 8),
                  Padding(padding: const EdgeInsets.only(left: 32),
                    child: Text(ky ? 'Ар бир тема боюнча 4 жолуга чейин, ар бир деңгээлде 20 жолуга чейин.'
                        : 'До 4 проверок на тему и до 20 на уровень.',
                      style: const TextStyle(fontSize: 13, height: 1.4, color: LearningColors.muted))),
                ]),
                const SizedBox(height: 18),
                if (_statusUnavailable)
                  TextButton.icon(onPressed: _busy ? null : _refresh,
                    icon: const Icon(Icons.refresh_rounded), label: Text('retry'.tr())),
                if (!_signedIn && !DesignPreview.enabled) ...[
                  Text('premium_sign_in_required'.tr()), const SizedBox(height: 12),
                ],
                if (direct && _signedIn) ...[
                  if (!_busy && !_statusUnavailable)
                    ValueListenableBuilder(
                      valueListenable: PremiumService.details,
                      builder: (context, status, _) {
                        final until = status?.until;
                        if (status == null || status.active != active || (active && until == null)) {
                          return const SizedBox.shrink();
                        }
                        return Column(children: [
                          if (until != null)
                            Text(ky ? 'Калган күндөр сакталат.' : 'Оставшиеся дни сохранятся.',
                              style: const TextStyle(color: LearningColors.muted, fontSize: 13)),
                          finikMembershipButton(FirebaseAuth.instance.currentUser!.uid, ky, until),
                        ]);
                      },
                    ),
                ] else if (!active)
                  FilledButton(
                    onPressed: _busy ? null : () => _billing(),
                    child: Padding(padding: const EdgeInsets.symmetric(vertical: 12),
                      child: Text((_signedIn || DesignPreview.enabled
                          ? 'video_open_paywall' : 'premium_sign_in').tr())),
                  ),
                const SizedBox(height: 12),
                if (!direct) ...[
                OutlinedButton.icon(
                  onPressed: _busy ? null : () => _billing(restore: true),
                  icon: const Icon(Icons.restore_rounded),
                  label: Text('premium_restore'.tr()),
                ),
                TextButton.icon(
                  onPressed: _busy ? null : () => _openUrl(Uri.parse(
                    'https://play.google.com/store/account/subscriptions')),
                  icon: const Icon(Icons.open_in_new_rounded),
                  label: Text('premium_manage'.tr()),
                ),
                const SizedBox(height: 12),
                Text('premium_store_notice'.tr(), style: const TextStyle(
                  color: LearningColors.muted, height: 1.5, fontSize: 13)),
                const SizedBox(height: 12),
                ],
                Wrap(alignment: WrapAlignment.center, spacing: 4, children: [
                  TextButton(onPressed: () => _openUrl(LegalConfig.httpsUri(LegalConfig.privacyUrl)),
                    child: Text('privacy_policy'.tr())),
                  TextButton(onPressed: () => _openUrl(LegalConfig.httpsUri(LegalConfig.termsUrl)),
                    child: Text('terms_of_use'.tr())),
                ]),
              ],
            ),
          ),
        ),
      )),
    );
  }
}

Widget _panel(List<Widget> children) => Container(
  padding: const EdgeInsets.all(16),
  decoration: BoxDecoration(color: Colors.white,
    borderRadius: BorderRadius.circular(17),
    border: Border.all(color: const Color(0xFFE2E8EE))),
  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: children),
);

Widget _line(IconData icon, String label, String value) => Row(children: [
  Icon(icon, size: 21, color: const Color(0xFF506E8D)),
  const SizedBox(width: 11),
  Expanded(child: Text(label, style: const TextStyle(color: LearningColors.ink))),
  const SizedBox(width: 8),
  Flexible(child: Align(
    alignment: Alignment.centerRight,
    child: Text(value, textAlign: TextAlign.end,
        style: const TextStyle(fontWeight: FontWeight.w600, color: LearningColors.ink)))),
]);

class _Ridges extends CustomPainter {
  const _Ridges();

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = const Color(0xFF213D59));
    final w = size.width;
    final h = size.height;
    canvas.save();
    canvas.translate(0, h);
    canvas.scale(w / 360, 1);
    final rear = Path()
      ..moveTo(0, -21)..lineTo(36, -32)..lineTo(53, -24)
      ..lineTo(72, -28)..lineTo(112, -13)..lineTo(174, -24)
      ..lineTo(192, -20)..lineTo(229, -36)..lineTo(243, -30)
      ..lineTo(281, -46)..lineTo(300, -35)..lineTo(309, -38)
      ..lineTo(337, -23)..lineTo(360, -29)..lineTo(360, 0)..lineTo(0, 0)..close();
    canvas.drawPath(rear, Paint()..color = const Color(0xFF45617B));
    final front = Path()
      ..moveTo(0, -13)..lineTo(61, -21)..lineTo(106, -10)
      ..lineTo(161, -16)..lineTo(213, -9)..lineTo(267, -22)
      ..lineTo(288, -17)..lineTo(332, -27)..lineTo(360, -20)
      ..lineTo(360, 0)..lineTo(0, 0)..close();
    canvas.drawPath(front, Paint()..color = const Color(0xFF304E69));
    canvas.restore();
  }

  @override
  bool shouldRepaint(_Ridges oldDelegate) => false;
}
