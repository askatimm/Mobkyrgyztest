import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:easy_localization/easy_localization.dart';
import 'package:url_launcher/url_launcher.dart';
import '../services/auth_service.dart';
import 'screens/login_screen.dart';
import 'screens/membership_screen.dart';
import 'screens/account_privacy_screen.dart';
import 'services/premium_service.dart';
import 'widgets/premium_feedback.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'preview/design_preview.dart';
import 'widgets/video_design.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  bool _isSoundEnabled = true;
  String _avatarPath = 'assets/images/avatar_1.jpeg';
  String _previewName = '';

  Future<void> _openPremium() async {
    if (DesignPreview.enabled || PremiumService.directFinik || PremiumService.premiumStatus.value) {
      await Navigator.of(context).push(MaterialPageRoute<void>(
        builder: (_) => const MembershipScreen(),
      ));
      return;
    }
    await openPremiumPaywall(context);
  }

  @override
  void initState() {
    super.initState();
    _loadSettings();
  }

  Future<void> _loadSettings() async {
    if (DesignPreview.enabled) return;
    final prefs = await SharedPreferences.getInstance();
    if (!mounted) return;

    setState(() {
      _isSoundEnabled = prefs.getBool('test_sound') ?? true;
      _avatarPath =
          prefs.getString('avatar_path') ?? 'assets/images/avatar_1.jpeg';
    });
  }

  Future<void> _saveSoundSetting(bool value) async {
    if (!DesignPreview.enabled) {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool('test_sound', value);
    }
    if (!mounted) return;
    setState(() => _isSoundEnabled = value);
  }

  void _editName() {
    final user = DesignPreview.enabled ? null : FirebaseAuth.instance.currentUser;

    final controller = TextEditingController(
      text: DesignPreview.enabled ? _previewName : user?.displayName ?? '',
    );
    showDialog(
      context: context,
      builder: (_) => AlertDialog(
        title: Text("edit_name".tr()),
        content: TextField(
          controller: controller,
          decoration: InputDecoration(hintText: "enter_name".tr()),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text("cancel".tr()),
          ),
          TextButton(
            onPressed: () async {
              if (DesignPreview.enabled) {
                _previewName = controller.text.trim();
              } else {
                final user = FirebaseAuth.instance.currentUser;
                await user?.updateDisplayName(controller.text.trim());
                await user?.reload();
              }

              if (!mounted) return;

              setState(() {});
              Navigator.pop(context);
            },
            child: Text("save".tr()),
          ),
        ],
      ),
    ).whenComplete(controller.dispose);
  }

  void _changeAvatar() {
    final avatars = [
      'assets/images/avatar_1.jpeg',
      'assets/images/avatar_2.jpeg',
      'assets/images/avatar_3.jpeg',
    ];
    showDialog(
      context: context,
      builder: (_) => AlertDialog(
        title: Text("avatar".tr()),
        content: Row(
          mainAxisAlignment: MainAxisAlignment.spaceEvenly,
          children: avatars.map((path) {
            return GestureDetector(
              onTap: () async {
                if (!DesignPreview.enabled) {
                  final prefs = await SharedPreferences.getInstance();
                  await prefs.setString('avatar_path', path);
                }
                if (!mounted) return;
                setState(() => _avatarPath = path);
                Navigator.pop(context);
              },
              child: CircleAvatar(
                radius: 32,
                backgroundImage: AssetImage(path),
              ),
            );
          }).toList(),
        ),
      ),
    );
  }

  Future<void> _sendFeedback() async {
    if (DesignPreview.enabled) {
      _showPreviewNotice();
      return;
    }
    final uri = Uri(
      scheme: 'mailto',
      path: 'info@kyrgyztest.gov.kg',
      query: 'subject=Feedback&body=Описание проблемы:',
    );
    await launchUrl(uri);
  }

  AuthService? _authService;

  void _showPreviewNotice() {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('design_preview_action'.tr())),
    );
  }

  Future<void> _logout() async {
    if (DesignPreview.enabled) {
      _showPreviewNotice();
      return;
    }
    await (_authService ??= AuthService()).signOut();

    if (!mounted) return;

    Navigator.of(context).pushAndRemoveUntil(
      MaterialPageRoute(builder: (_) => const LoginScreen()),
      (route) => false,
    );
  }

  Widget _settingsContainer(List<Widget> children) {
    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      padding: const EdgeInsets.symmetric(vertical: 6),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.95),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: LearningColors.border),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.05),
            blurRadius: 10,
            offset: const Offset(0, 4),
          ),
        ],
      ),
      child: Column(children: children),
    );
  }

  @override
  Widget build(BuildContext context) {
    final user = DesignPreview.enabled ? null : FirebaseAuth.instance.currentUser;

    final userName = DesignPreview.enabled
        ? (_previewName.isEmpty ? 'design_preview_profile'.tr() : _previewName)
        : user?.displayName?.trim().isNotEmpty == true
        ? user!.displayName!
        : 'User';
    return Scaffold(
      // Прозрачный AppBar, чтобы фон был виден под ним
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        title: Text("settings".tr()),
        centerTitle: true,
        backgroundColor: Colors.transparent,
        elevation: 0,
      ),
      body: Container(
        width: double.infinity,
        height: double.infinity,
        decoration: BoxDecoration(
          image: DecorationImage(
            image: const AssetImage(
              'assets/images/bg_sett.webp',
            ), // Ваш фоновый рисунок
            fit: BoxFit.cover,
            colorFilter: ColorFilter.mode(
              Colors.white.withValues(alpha: 0.35),
              BlendMode.lighten,
            ),
          ),
        ),
        child: SafeArea(
          // Используем SafeArea внутри контейнера, чтобы контент не залезал под челку
          child: SingleChildScrollView(
            child: Column(
              children: [
                const SizedBox(height: 24),
                if (DesignPreview.enabled)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 20, vertical: 8),
                    child: DesignPreviewNotice(),
                  ),

                /// ===== PROFILE =====
                GestureDetector(
                  onTap: _changeAvatar,
                  child: Stack(
                    alignment: Alignment.bottomRight,
                    children: [
                      Container(
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          boxShadow: [
                            BoxShadow(
                              color: Colors.black.withValues(alpha: 0.12),
                              blurRadius: 10,
                              offset: const Offset(0, 4),
                            ),
                          ],
                        ),
                        child: CircleAvatar(
                          radius: 50,
                          backgroundColor: Colors.white,
                          child: CircleAvatar(
                            radius: 46,
                            backgroundImage: AssetImage(_avatarPath),
                          ),
                        ),
                      ),

                      Container(
                        width: 30,
                        height: 30,
                        decoration: BoxDecoration(
                          color: Colors.blueAccent,
                          shape: BoxShape.circle,
                          border: Border.all(color: Colors.white, width: 2),
                        ),
                        child: const Icon(
                          Icons.add,
                          color: Colors.white,
                          size: 18,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 10),
                TextButton.icon(
                  onPressed: () {
                    _editName();
                    // Чтобы одновременно менять имя и аватар, можно вызвать по очереди
                    // или объединить в одно окно
                  },
                  icon: const Icon(Icons.edit, size: 16),
                  label: Text(
                    userName,
                    style: const TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.bold,
                      color: Colors.black87,
                    ),
                  ),
                ),
                // Кнопка смены аватара отдельно для удобства

                /// ===== LANGUAGE + SOUND =====
                _settingsContainer([
                  ListTile(
                    leading: const Icon(
                      Icons.language,
                      color: Colors.blueAccent,
                    ),
                    title: Text("language".tr()),
                    subtitle: Text(
                      context.locale.languageCode == 'ky'
                          ? "Кыргызча"
                          : "Русский",
                    ),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () async {
                      if (context.locale.languageCode == 'ru') {
                        await context.setLocale(const Locale('ky'));
                      } else {
                        await context.setLocale(const Locale('ru'));
                      }
                      setState(() {});
                    },
                  ),
                  const Divider(height: 1),
                  SwitchListTile(
                    secondary: const Icon(
                      Icons.volume_up,
                      color: Colors.blueAccent,
                    ),
                    title: Text("sound_in_tests".tr()),
                    value: _isSoundEnabled,
                    onChanged: _saveSoundSetting,
                  ),
                ]),

                /// ===== OTHER SETTINGS =====
                _settingsContainer([
                  ListTile(
                    leading: const Icon(Icons.workspace_premium_rounded, color: LearningColors.blue),
                    title: Text('premium_membership'.tr()),
                    subtitle: ValueListenableBuilder(
                      valueListenable: PremiumService.details,
                      builder: (context, status, _) {
                        if (status == null) return Text(context.locale.languageCode == 'ky' ? 'Кирүү укугун текшерүү' : 'Проверить доступ');
                        final until = status.until;
                        if (until == null) {
                          return Text((status.active ? 'premium_active' : 'premium_inactive').tr());
                        }
                        final ky = context.locale.languageCode == 'ky';
                        return Text(ky ? '${finikDate(until)} чейин активдүү'
                            : 'Активен до ${finikDate(until)}',
                            style: const TextStyle(color: Colors.teal));
                      },
                    ),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: _openPremium,
                  ),
                  const Divider(height: 1),
                  if (user != null && !user.isAnonymous && user.email != null) ...[
                    ListTile(
                      leading: Icon(user.emailVerified ? Icons.mark_email_read_outlined
                          : Icons.mail_outline, color: LearningColors.blue),
                      title: Text(context.locale.languageCode == 'ky'
                          ? (user.emailVerified ? 'Почта ырасталды' : 'Почтаны ырастоо')
                          : (user.emailVerified ? 'Почта подтверждена' : 'Подтвердить почту')),
                      subtitle: Text(user.email!),
                      onTap: user.emailVerified ? null : () async {
                        await showEmailVerification(context, user, context.locale.languageCode == 'ky');
                        if (mounted) setState(() {});
                      },
                    ),
                    const Divider(height: 1),
                  ],
                  ListTile(
                    leading: const Icon(Icons.privacy_tip_outlined, color: LearningColors.blue),
                    title: Text('account_privacy'.tr()),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(
                      builder: (_) => const AccountPrivacyScreen(),
                    )),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    leading: const Icon(
                      Icons.feedback_outlined,
                      color: Colors.blueAccent,
                    ),
                    title: Text("feedback".tr()),
                    onTap: _sendFeedback,
                  ),
                  const Divider(height: 1),
                  ListTile(
                    leading: const Icon(
                      Icons.phone_android,
                      color: Colors.blueAccent,
                    ),
                    title: const Text("+996 (555) 00-06-61"),
                    subtitle: Text(context.locale.languageCode == 'ky' ? 'Колдоо кызматы' : 'Служба поддержки'),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    leading: const Icon(Icons.logout, color: Colors.redAccent),
                    title: Text(
                      context.locale.languageCode == 'ky' ? 'Чыгуу' : 'Выйти',
                      style: const TextStyle(color: Colors.redAccent),
                    ),
                    onTap: _logout,
                  ),
                ]),
                const SizedBox(height: 125),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
