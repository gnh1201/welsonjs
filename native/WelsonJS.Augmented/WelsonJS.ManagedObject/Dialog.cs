using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace WelsonJS.ManagedObject
{
    [ComVisible(true)]
    [Guid("ac1f8ba9-904a-434e-8a0a-9652a336a91b")]
    [ProgId("WelsonJS.Dialog")]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class Dialog
    {
        public string ShowDialog(string text, string caption)
        {
            try { return ShowPrompt(text, caption); }
            catch (Exception ex) { DebugEvents.Emit("dialog", "error", "ShowDialog failed", ex.Message); throw; }
        }

        private static string ShowPrompt(string text, string caption)
        {
            // A form shown with ShowDialog() is not disposed when it closes,
            // so dispose it (and its child controls) explicitly.
            using (Form prompt = new Form()
            {
                Width = 500,
                Height = 150,
                FormBorderStyle = FormBorderStyle.FixedDialog,
                Text = caption,
                StartPosition = FormStartPosition.CenterScreen
            })
            {
                Label textLabel = new Label() { Left = 50, Top = 20, Width = 400, Text = text };
                TextBox textBox = new TextBox() { Left = 50, Top = 50, Width = 400 };
                Button confirmation = new Button() { Text = "Ok", Left = 350, Width = 100, Top = 70, DialogResult = DialogResult.OK };
                prompt.Controls.Add(textBox);
                prompt.Controls.Add(confirmation);
                prompt.Controls.Add(textLabel);
                prompt.AcceptButton = confirmation;

                return prompt.ShowDialog() == DialogResult.OK ? textBox.Text : "";
            }
        }

        public string OpenFileDialog(string filter = "All files (*.*)|*.*")
        {
            try { return PickFile(filter); }
            catch (Exception ex) { DebugEvents.Emit("dialog", "error", "OpenFileDialog failed", ex.Message); throw; }
        }

        private static string PickFile(string filter)
        {
            string filepath = string.Empty;

            using (var dialog = new OpenFileDialog())
            {
                dialog.Filter = filter;
                dialog.RestoreDirectory = true;
                if (dialog.ShowDialog() == DialogResult.OK)
                {
                    filepath = dialog.FileName;
                }
            }

            return filepath;
        }

        public int Alert(string message, string title = "Dialog")
        {
            try { MessageBox.Show(message, title); }
            catch (Exception ex) { DebugEvents.Emit("dialog", "error", "Alert failed", ex.Message); throw; }

            return 0;
        }

        [ComVisible(true)]
        public bool Confirm(string message, string title = "Dialog")
        {
            try { return MessageBox.Show(message, title, MessageBoxButtons.YesNo) == DialogResult.Yes; }
            catch (Exception ex) { DebugEvents.Emit("dialog", "error", "Confirm failed", ex.Message); throw; }
        }
    }
}
