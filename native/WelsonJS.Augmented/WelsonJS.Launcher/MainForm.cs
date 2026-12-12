// MainForm.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2025 Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
// 
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Security.Principal;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace WelsonJS.Launcher
{
    public partial class MainForm : Form
    {
        private const string _entryFileName = "bootstrap.bat";
        private readonly string _dateTimeFormat;
        private readonly TraceLogger _logger;

        private string _workingDirectory;
        private string _instanceId;
        private string _scriptName;

        public MainForm(TraceLogger logger = null)
        {
            // Set the logger
            _logger = logger ?? new TraceLogger(typeof(Program));

            // Set the datetime format
            _dateTimeFormat = Program.GetAppConfig("DateTimeFormat");

            // Initialize UI
            InitializeComponent();
            UpdateAzureSignInMenu();

            // Check the user is an Administator
            if (IsInAdministrator())
            {
                Text += " (Administrator)";
            }

            // Send to the tray (to the background)
            notifyIcon1.DoubleClick += OnShow;
            openLauncherToolStripMenuItem.Click += OnShow;
            exitToolStripMenuItem.Click += OnExit;

            // Autostart the resource server
            if (Program.GetAppConfig("ResourceServerAutoStart").ToLower() == "true")
            {
                RunResourceServer();
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                this.Hide();
                this.ShowInTaskbar = false;
                notifyIcon1.Visible = true;
            }
            base.OnFormClosing(e);
        }

        private void OnShow(object sender, EventArgs e)
        {
            this.Show();
            this.WindowState = FormWindowState.Normal;
            this.ShowInTaskbar = true;
            this.Focus();
            notifyIcon1.Visible = false;
        }

        private void OnExit(object sender, EventArgs e)
        {
            notifyIcon1.Visible = false;
            Application.Exit();
        }

        private void EnableUI()
        {
            label1.Text = "Choose the location of WelsonJS application package.";
            btnRunFromZipFile.Enabled = true;
            btnRunFromExternalLink.Enabled = true;
            cbUseSpecificScript.Enabled = true;
            cbInteractiveServiceApp.Enabled = true;
            if (cbUseSpecificScript.Checked)
            {
                txtUseSpecificScript.Enabled = true;
            }
        }

        private void DisableUI()
        {
            label1.Text = "Please wait...";
            btnRunFromZipFile.Enabled = false;
            btnRunFromExternalLink.Enabled = false;
            cbUseSpecificScript.Enabled = false;
            cbInteractiveServiceApp.Enabled = false;
            txtUseSpecificScript.Enabled = false;
        }

        private void SafeInvoke(Action action)
        {
            if (InvokeRequired)
            {
                Invoke(action);
            }
            else
            {
                action();
            }
        }

        private void btnRunFromExternalLink_Click(object sender, EventArgs e)
        {
            MessageBox.Show("Coming soon...!");
        }

        private void btnRunFromZipFile_Click(object sender, EventArgs e)
        {
            using (var openFileDialog = new OpenFileDialog())
            {
                openFileDialog.Filter = "zip files (*.zip)|*.zip|All files (*.*)|*.*";
                openFileDialog.FilterIndex = 2;
                openFileDialog.RestoreDirectory = true;

                if (openFileDialog.ShowDialog() == DialogResult.OK)
                {
                    string filePath = openFileDialog.FileName;
                    string scriptName = txtUseSpecificScript.Text;
                    bool useSpecificScript = cbUseSpecificScript.Checked;
                    bool interactiveService = cbInteractiveServiceApp.Checked;

                    DisableUI();
                    Task.Run(() => RunAppPackageFile(filePath, scriptName, useSpecificScript, interactiveService));
                }
            }
        }

        private void RunAppPackageFile(string filePath, string scriptName, bool useSpecificScript, bool interactiveService)
        {
            _instanceId = Guid.NewGuid().ToString();
            _workingDirectory = Program.GetWorkingDirectory(_instanceId);
            _scriptName = scriptName;

            try
            {
                // check if the working directory exists
                if (Directory.Exists(_workingDirectory))
                {
                    throw new InvalidOperationException("GUID validation failed. Directory already exists.");
                }

                // try to extract ZIP file
                ZipFile.ExtractToDirectory(filePath, _workingDirectory);

                // record the first deploy time
                Program.RecordFirstDeployTime(_workingDirectory, _instanceId);

                // follow the sub-directory
                _workingDirectory = Program.GetWorkingDirectory(_instanceId, true);

                // Run the application
                Program.RunCommandPrompt(_workingDirectory, _entryFileName, _scriptName, useSpecificScript, interactiveService);
            }
            catch (Exception ex)
            {
                SafeInvoke(() => MessageBox.Show($"Extraction failed: {ex.Message}", "Error", MessageBoxButtons.OK, MessageBoxIcon.Error));
            }

            // Enable UI
            SafeInvoke(() => EnableUI());
        }

        private bool RunResourceServer()
        {
            Program.InitializeResourceServer();

            if (Program._resourceServer == null)
            {
                _logger.Error("Resource server failed to initialize.");
                return false;
            }

            if (!Program._resourceServer.IsRunning())
            {
                Program._resourceServer.Start(false);

                string text = "Open the editor...";
                startTheEditorToolStripMenuItem.Text = text;
                btnStartTheEditor.Text = text;
            }

            return Program._resourceServer.IsRunning();
        }
        private bool IsInAdministrator()
        {
            try
            {
                WindowsPrincipal wp = new WindowsPrincipal(WindowsIdentity.GetCurrent());
                return wp.IsInRole(WindowsBuiltInRole.Administrator);
            }
            catch (Exception ex)
            {
                _logger.Info($"The current user is not an administrator, or the check failed: {ex.Message}");
                return false;
            }
        }

        private void LaunchEditor()
        {
            if (RunResourceServer())
            {
                Program.OpenWebBrowser(Program._resourceServer.GetPrefix());
            }
            else
            {
                _logger.Error("Failed to start the resource server.");
                MessageBox.Show(
                    "Failed to start the resource server. Please check your configuration or try again.",
                    "Resource Server Error",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private void cbUseSpecificScript_CheckedChanged(object sender, EventArgs e)
        {
            txtUseSpecificScript.Enabled = cbUseSpecificScript.Checked;
        }

        private void userdefinedVariablesToolStripMenuItem_Click(object sender, EventArgs e)
        {
            (new EnvForm()).Show();
        }

        private void instancesToolStripMenuItem_Click(object sender, EventArgs e)
        {
            (new InstancesForm()).Show();
        }

        private void runAsAdministratorToolStripMenuItem_Click(object sender, EventArgs e)
        {
            if (!IsInAdministrator())
            {
                ProcessStartInfo procInfo = new ProcessStartInfo
                {
                    UseShellExecute = true,
                    FileName = Application.ExecutablePath,
                    WorkingDirectory = Environment.CurrentDirectory,
                    Verb = "runas"
                };

                try
                {
                    Process.Start(procInfo);
                    Application.Exit();
                }
                catch (Exception ex)
                {
                    MessageBox.Show($"Failed to run as Administrator: {ex.Message}", "Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            }
            else
            {
                MessageBox.Show("Already running as Administrator.");
            }
        }

        // Developer Mode, in the tray menu and the Settings menu: shows whether Windows Developer
        // Mode is on (checked) and turns it on or off after a confirmation; Windows then asks for
        // consent (UAC). The state is read again each time a menu opens.
        private void contextMenuStrip1_Opening(object sender, System.ComponentModel.CancelEventArgs e)
        {
            RefreshDeveloperModeMenu();
        }

        private void settingsToolStripMenuItem_DropDownOpening(object sender, EventArgs e)
        {
            RefreshDeveloperModeMenu();
        }

        private void RefreshDeveloperModeMenu()
        {
            try
            {
                SetDeveloperModeMenu(DeveloperMode.IsEnabled(), true);
            }
            catch (Exception ex)
            {
                _logger.Warn($"Could not read the Developer Mode setting: {ex.Message}");
                SetDeveloperModeMenu(false, false);
            }
        }

        private void SetDeveloperModeMenu(bool isChecked, bool enabled)
        {
            foreach (ToolStripMenuItem item in new[] { developerModeToolStripMenuItem, settingsDeveloperModeToolStripMenuItem })
            {
                item.Checked = isChecked;
                item.Enabled = enabled;
            }
        }

        private void developerModeToolStripMenuItem_Click(object sender, EventArgs e)
        {
            bool enable;
            try
            {
                enable = !DeveloperMode.IsEnabled();
            }
            catch (Exception ex)
            {
                MessageBox.Show($"Could not read the Developer Mode setting: {ex.Message}", "Developer Mode", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            string question = enable
                ? "Turn on Windows Developer Mode?\n\nIt lets this PC install apps from any source, including loose (unsigned) packages such as the TinyCopilotPlus test package. Turn it off again when you no longer need it.\n\nWindows will ask for administrator consent."
                : "Turn off Windows Developer Mode?\n\nApps registered as loose packages (for example the TinyCopilotPlus test package) may stop working.\n\nWindows will ask for administrator consent.";
            if (MessageBox.Show(question, "Developer Mode", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
                return;

            try
            {
                if (!DeveloperMode.SetEnabled(enable)) return;   // UAC declined
                _logger.Info("Developer Mode turned " + (enable ? "on" : "off") + ".");
                SetDeveloperModeMenu(enable, true);
            }
            catch (Exception ex)
            {
                _logger.Error("Could not change the Developer Mode setting", ex);
                MessageBox.Show($"Could not change the Developer Mode setting: {ex.Message}", "Developer Mode", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void globalSettingsToolStripMenuItem_Click(object sender, EventArgs e)
        {
            (new GlobalSettingsForm()).Show();
        }

        // Settings > Sign in to Azure... / Sign out of Azure (account): the account that reads
        // Azure Key Vault secrets for WelsonJS scripts (AzureKeyVault, /credentials/keyvault/...).
        // The same item is in the Settings menu and the tray menu.
        private void UpdateAzureSignInMenu()
        {
            string account = AzureKeyVault.Instance.Account;
            string text = account == null ? "Sign in to Azure..." : $"Sign out of Azure ({account})";
            azureSignInToolStripMenuItem.Text = text;
            trayAzureSignInToolStripMenuItem.Text = text;
        }

        private void SetAzureSignInMenuEnabled(bool enabled)
        {
            azureSignInToolStripMenuItem.Enabled = enabled;
            trayAzureSignInToolStripMenuItem.Enabled = enabled;
        }

        private async void azureSignInToolStripMenuItem_Click(object sender, EventArgs e)
        {
            AzureKeyVault keyVault = AzureKeyVault.Instance;
            if (keyVault.Account != null)
            {
                if (MessageBox.Show($"Sign out of Azure ({keyVault.Account})?\r\n\r\nWelsonJS scripts will not get Key Vault secrets until you sign in again.",
                    "WelsonJS", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) == DialogResult.OK)
                {
                    keyVault.SignOut();
                    UpdateAzureSignInMenu();
                }
                return;
            }

            if (!AzureKeyVault.IsConfigured)
            {
                MessageBox.Show("Set AzureClientId (the client ID of a Microsoft Entra ID app registration) in the launcher settings first.",
                    "WelsonJS", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            SetAzureSignInMenuEnabled(false);
            try
            {
                string account = await keyVault.SignInAsync();
                MessageBox.Show($"Signed in to Azure as {account ?? "(unknown account)"}.", "WelsonJS", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                _logger?.Error($"Azure sign-in failed: {ex.Message}");
                MessageBox.Show($"Azure sign-in failed: {ex.Message}", "WelsonJS", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            finally
            {
                SetAzureSignInMenuEnabled(true);
                UpdateAzureSignInMenu();
            }
        }

        private void btnStartTheEditor_Click(object sender, EventArgs e)
        {
            LaunchEditor();
        }

        private void startCodeEditorToolStripMenuItem_Click(object sender, EventArgs e)
        {
            LaunchEditor();
        }

        private void openCodeEditorToolStripMenuItem_Click(object sender, EventArgs e)
        {
            if (Program._resourceServer == null)
            {
                MessageBox.Show("A resource server is not running.");
                return;
            }

            Program.OpenWebBrowser(Program._resourceServer.GetPrefix());
        }

        private void btnJoinTheCommunity_Click(object sender, EventArgs e)
        {
            Program.OpenWebBrowser(Program.GetAppConfig("RepositoryUrl"));
        }
    }
}
