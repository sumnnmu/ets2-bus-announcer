param(
  [int]$Port,
  [string]$Token,
  [int]$ParentPid,
  [string]$ExePath = ''
)

$ErrorActionPreference = 'Stop'

# --- 让 WPF 使用物理像素友好渲染（控制台窗口已由外层 exe 用无窗口方式拉起本界面时避开） ---
try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CaNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
  [void][CaNative]::SetProcessDPIAware()
} catch {
  # DPI 设置失败不影响界面
}

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$script:Port = $Port
$script:Token = $Token
$script:rev = -1
$script:state = $null
$script:phase = ''
$script:installing = $false
$script:closed = $false
$script:forceMain = $false
$script:polling = $false
$script:brushCache = @{}

function Get-Color([string]$hex) {
  return [System.Windows.Media.Color][System.Windows.Media.ColorConverter]::ConvertFromString($hex)
}

function Get-Brush([string]$hex) {
  if (-not $script:brushCache.ContainsKey($hex)) {
    $b = New-Object System.Windows.Media.SolidColorBrush((Get-Color $hex))
    $b.Freeze()
    $script:brushCache[$hex] = $b
  }
  return $script:brushCache[$hex]
}

# 整体视觉沿用插件车机界面的设计语言：中性深灰底 + 草绿点缀 + 白底主按钮；
# 安装步骤用公交「站点线路」表达，不使用双栏布局与路面插画。
$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="客运报站 安装程序" Width="952" Height="644"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        ResizeMode="NoResize" WindowStartupLocation="CenterScreen"
        ShowInTaskbar="True" UseLayoutRounding="True" SnapsToDevicePixels="True"
        TextOptions.TextFormattingMode="Display"
        FontFamily="Microsoft YaHei UI, Microsoft YaHei, Segoe UI">
  <Window.Resources>
    <Style x:Key="PrimaryButton" TargetType="Button">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Foreground" Value="#141618"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="#F2F4F3" CornerRadius="10" Padding="18,0">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" RecognizesAccessKey="False"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#FFFFFF"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#D9DEDA"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="bd" Property="Background" Value="#393D42"/>
                <Setter Property="Foreground" Value="#8B9198"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="SecondaryButton" TargetType="Button">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Foreground" Value="#E6E9EC"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="Transparent" BorderBrush="#3E434A" BorderThickness="1" CornerRadius="10" Padding="18,0">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" RecognizesAccessKey="False"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#26292D"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#4C525A"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#2C3035"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="bd" Property="BorderBrush" Value="#2E3237"/>
                <Setter Property="Foreground" Value="#626973"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="GhostButton" TargetType="Button">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Foreground" Value="#E1E5E9"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="#2A2E33" BorderBrush="#3D424A" BorderThickness="1" CornerRadius="8" Padding="12,0">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" RecognizesAccessKey="False"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#33383E"/>
                <Setter TargetName="bd" Property="BorderBrush" Value="#4A5058"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#3A4047"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="WinButton" TargetType="Button">
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Width" Value="30"/>
      <Setter Property="Height" Value="28"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" Background="Transparent" CornerRadius="7">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#262A2E"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="bd" Property="Background" Value="#30343A"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <Grid x:Name="OuterRoot">
    <Border Margin="16" CornerRadius="16">
      <Border.Background>
        <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
          <GradientStop Color="#1A1C20" Offset="0"/>
          <GradientStop Color="#141619" Offset="0.55"/>
          <GradientStop Color="#101214" Offset="1"/>
        </LinearGradientBrush>
      </Border.Background>
      <Border.Effect>
        <DropShadowEffect BlurRadius="26" ShadowDepth="5" Direction="270" Opacity="0.45" Color="#000000"/>
      </Border.Effect>
      <Grid x:Name="Content" Width="920" Height="612">
        <!-- 背景路线装饰（低透明度） -->
        <Canvas IsHitTestVisible="False" ClipToBounds="True">
          <Path Data="M 704,-6 C 756,64 652,108 756,162 C 848,210 812,272 940,306" Stroke="#97C459" StrokeThickness="1.5" Opacity="0.09"/>
          <Ellipse Canvas.Left="691" Canvas.Top="-9" Width="14" Height="14" Stroke="#97C459" StrokeThickness="2" Opacity="0.15"/>
          <Ellipse Canvas.Left="749" Canvas.Top="155" Width="14" Height="14" Stroke="#97C459" StrokeThickness="2" Opacity="0.13"/>
          <Ellipse Canvas.Left="841" Canvas.Top="258" Width="14" Height="14" Stroke="#97C459" StrokeThickness="2" Opacity="0.11"/>
        </Canvas>

        <Grid>
          <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="*"/>
          </Grid.RowDefinitions>

          <!-- 顶栏 -->
          <Grid Margin="24,16,16,0" Height="38" VerticalAlignment="Top">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="Auto"/>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="Auto"/>
            </Grid.ColumnDefinitions>
            <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
              <Border Width="34" Height="34" CornerRadius="9" Background="#16A34A">
                <Canvas Width="34" Height="34">
                  <Border Canvas.Left="7" Canvas.Top="8" Width="20" Height="13" CornerRadius="3" Background="#FFFFFF" Opacity="0.95"/>
                  <Border Canvas.Left="10" Canvas.Top="11" Width="6" Height="5" CornerRadius="1.2" Background="#16A34A"/>
                  <Border Canvas.Left="18.5" Canvas.Top="11" Width="6" Height="5" CornerRadius="1.2" Background="#16A34A"/>
                  <Ellipse Canvas.Left="9" Canvas.Top="20" Width="4.8" Height="4.8" Fill="#0F172A"/>
                  <Ellipse Canvas.Left="20.5" Canvas.Top="20" Width="4.8" Height="4.8" Fill="#0F172A"/>
                </Canvas>
              </Border>
              <StackPanel Margin="11,0,0,0" VerticalAlignment="Center">
                <TextBlock Text="客运报站" FontSize="15" FontWeight="Bold" Foreground="#F3F5F7"/>
                <TextBlock Text="WestPlay 车机插件 · 安装程序" FontSize="10.5" Foreground="#87909B" Margin="0,2,0,0"/>
              </StackPanel>
            </StackPanel>
            <StackPanel Grid.Column="2" Orientation="Horizontal" VerticalAlignment="Center">
              <Border Background="#202327" BorderBrush="#31353B" BorderThickness="1" CornerRadius="11" Padding="9,4" VerticalAlignment="Center">
                <TextBlock x:Name="TopVersion" Text="v1.6.13" FontSize="10.5" FontWeight="SemiBold" Foreground="#AEB6C0"/>
              </Border>
              <Button x:Name="BtnMin" Style="{StaticResource WinButton}" ToolTip="最小化" Margin="14,0,0,0">
                <Grid Width="12" Height="12">
                  <Border Width="11" Height="1.5" Background="#939BA6" HorizontalAlignment="Center" VerticalAlignment="Center"/>
                </Grid>
              </Button>
              <Button x:Name="BtnClose" Style="{StaticResource WinButton}" ToolTip="关闭" Margin="2,0,0,0">
                <Path Data="M1,1 L9,9 M9,1 L1,9" Stroke="#939BA6" StrokeThickness="1.3" Width="10" Height="10" Stretch="None"/>
              </Button>
            </StackPanel>
          </Grid>

          <!-- 主内容 -->
          <Grid Grid.Row="1" Margin="44,14,44,22">
            <Grid.RowDefinitions>
              <RowDefinition Height="Auto"/>
              <RowDefinition Height="Auto"/>
              <RowDefinition Height="Auto"/>
              <RowDefinition Height="Auto"/>
              <RowDefinition Height="Auto"/>
              <RowDefinition Height="Auto"/>
              <RowDefinition Height="*"/>
              <RowDefinition Height="Auto"/>
              <RowDefinition Height="Auto"/>
            </Grid.RowDefinitions>

            <!-- 标题区 -->
            <StackPanel>
              <StackPanel Orientation="Horizontal">
                <Border Width="6" Height="6" CornerRadius="3" Background="#97C459" VerticalAlignment="Center"/>
                <TextBlock x:Name="HeroKicker" Text="安装向导" FontSize="11.5" FontWeight="SemiBold" Foreground="#97C459" Margin="7,0,0,0"/>
              </StackPanel>
              <TextBlock x:Name="HeroTitle" Text="把客运报站装进 WestPlay" FontSize="26" FontWeight="Bold" Foreground="#F4F6F7" Margin="0,9,0,0"/>
              <TextBlock x:Name="HeroSub" Text="不改游戏文件。装好后在车机主屏打开「客运报站」，下一站、剩余距离和语音播报就都就位了。"
                         FontSize="12.5" Foreground="#969DA7" TextWrapping="Wrap" LineHeight="20" Margin="0,9,0,0"/>
            </StackPanel>

            <!-- 安装目标卡片 -->
            <Border x:Name="TargetCard" Grid.Row="1" Background="#202225" BorderBrush="#30343A" BorderThickness="1" CornerRadius="16" Padding="18,12,18,14" Margin="0,20,0,0">
              <StackPanel>
                <Grid Height="48">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="44"/>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                  </Grid.ColumnDefinitions>
                  <Border Width="40" Height="40" CornerRadius="11" Background="#2A2E33" VerticalAlignment="Center" HorizontalAlignment="Left">
                    <Viewbox Width="19" Height="19" HorizontalAlignment="Center" VerticalAlignment="Center">
                      <Path Data="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z" Fill="#97C459" Stretch="Uniform"/>
                    </Viewbox>
                  </Border>
                  <StackPanel Grid.Column="1" VerticalAlignment="Center" Margin="10,0,8,0">
                    <TextBlock Text="WestPlay" FontSize="13.5" FontWeight="SemiBold" Foreground="#F2F4F6"/>
                    <TextBlock x:Name="RowWpPath" Text="正在查找安装目录…" FontSize="11.5" Foreground="#8D95A0" Margin="0,4,0,0" TextTrimming="CharacterEllipsis" TextWrapping="NoWrap"/>
                  </StackPanel>
                  <StackPanel Grid.Column="2" Orientation="Horizontal" VerticalAlignment="Center">
                    <Border x:Name="RowWpPill" CornerRadius="12" Background="#1E2E25" Padding="9,4" VerticalAlignment="Center">
                      <StackPanel Orientation="Horizontal">
                        <Path x:Name="RowWpPillCheck" Data="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" Fill="#97C459" Width="9" Height="9" Stretch="Uniform" VerticalAlignment="Center" Margin="0,0,4,0"/>
                        <TextBlock x:Name="RowWpPillText" Text="已找到" FontSize="11" FontWeight="SemiBold" Foreground="#97C459"/>
                      </StackPanel>
                    </Border>
                    <Button x:Name="BtnChangeDir" Content="更改" Style="{StaticResource GhostButton}" Height="29" MinWidth="50" Margin="10,0,0,0"/>
                  </StackPanel>
                </Grid>

                <Border Height="1" Background="#2E3238" Margin="0,11,0,11"/>

                <Grid>
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                    <ColumnDefinition Width="*"/>
                  </Grid.ColumnDefinitions>

                  <Grid Grid.Column="0">
                    <Grid.ColumnDefinitions>
                      <ColumnDefinition Width="32"/>
                      <ColumnDefinition Width="*"/>
                    </Grid.ColumnDefinitions>
                    <Border Width="30" Height="30" CornerRadius="9" Background="#2A2E33" VerticalAlignment="Top" HorizontalAlignment="Left">
                      <Viewbox Width="16" Height="16" HorizontalAlignment="Center" VerticalAlignment="Center">
                        <Path Data="M20 8h-3V4H3c-1.1 0-2 .9-2 2v11h2c0 1.66 1.34 3 3 3s3-1.34 3-3h6c0 1.66 1.34 3 3 3s3-1.34 3-3h2v-5l-3-4zM6 18.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm13.5-9l1.96 2.5H17V9.5h2.5zm-1.5 9c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z" Fill="#B6BEC9" Stretch="Uniform"/>
                      </Viewbox>
                    </Border>
                    <StackPanel Grid.Column="1" Margin="10,0,0,0">
                      <Grid>
                        <Grid.ColumnDefinitions>
                          <ColumnDefinition Width="*"/>
                          <ColumnDefinition Width="Auto"/>
                        </Grid.ColumnDefinitions>
                        <TextBlock Text="欧洲卡车模拟 2" FontSize="12.5" FontWeight="SemiBold" Foreground="#E8ECEF" VerticalAlignment="Center"/>
                        <Border Grid.Column="1" x:Name="RowEts2Pill" CornerRadius="11" Background="#1E2E25" Padding="8,3" VerticalAlignment="Center">
                          <StackPanel Orientation="Horizontal">
                            <Path x:Name="RowEts2PillCheck" Data="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" Fill="#97C459" Width="8" Height="8" Stretch="Uniform" VerticalAlignment="Center" Margin="0,0,4,0"/>
                            <TextBlock x:Name="RowEts2PillText" Text="已关闭" FontSize="10.5" FontWeight="SemiBold" Foreground="#97C459"/>
                          </StackPanel>
                        </Border>
                      </Grid>
                      <TextBlock x:Name="RowEts2Sub" Text="检查游戏是否在运行…" FontSize="11" Foreground="#8D95A0" Margin="0,4,0,0" TextTrimming="CharacterEllipsis" TextWrapping="NoWrap"/>
                    </StackPanel>
                  </Grid>

                  <Border Grid.Column="1" Width="1" Background="#2E3238" Margin="14,1,14,1"/>

                  <Grid Grid.Column="2">
                    <Grid.ColumnDefinitions>
                      <ColumnDefinition Width="32"/>
                      <ColumnDefinition Width="*"/>
                    </Grid.ColumnDefinitions>
                    <Border Width="30" Height="30" CornerRadius="9" Background="#2A2E33" VerticalAlignment="Top" HorizontalAlignment="Left">
                      <Viewbox Width="16" Height="16" HorizontalAlignment="Center" VerticalAlignment="Center">
                        <Path Data="M20.5 3l-.16.03L15 5.1 9 3 3.36 4.9c-.21.07-.36.25-.36.48V20.5c0 .28.22.5.5.5l.16-.03L9 18.9l6 2.1 5.64-1.9c.21-.07.36-.25.36-.48V3.5c0-.28-.22-.5-.5-.5zM15 19l-6-2.11V5l6 2.11V19z" Fill="#B6BEC9" Stretch="Uniform"/>
                      </Viewbox>
                    </Border>
                    <StackPanel Grid.Column="1" Margin="10,0,0,0">
                      <Grid>
                        <Grid.ColumnDefinitions>
                          <ColumnDefinition Width="*"/>
                          <ColumnDefinition Width="Auto"/>
                        </Grid.ColumnDefinitions>
                        <TextBlock Text="百步地图" FontSize="12.5" FontWeight="SemiBold" Foreground="#E8ECEF" VerticalAlignment="Center"/>
                        <Border Grid.Column="1" x:Name="RowBaibuPill" CornerRadius="11" Background="#1E2E25" Padding="8,3" VerticalAlignment="Center">
                          <StackPanel Orientation="Horizontal">
                            <Path x:Name="RowBaibuPillCheck" Data="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" Fill="#97C459" Width="8" Height="8" Stretch="Uniform" VerticalAlignment="Center" Margin="0,0,4,0"/>
                            <TextBlock x:Name="RowBaibuPillText" Text="已安装" FontSize="10.5" FontWeight="SemiBold" Foreground="#97C459"/>
                          </StackPanel>
                        </Border>
                      </Grid>
                      <TextBlock x:Name="RowBaibuSub" Text="检测到百步地图时自动做语音协作与真实公里数" FontSize="11" Foreground="#8D95A0" Margin="0,4,0,0" TextTrimming="CharacterEllipsis" TextWrapping="NoWrap"/>
                    </StackPanel>
                  </Grid>
                </Grid>
              </StackPanel>
            </Border>

            <TextBlock x:Name="MainError" Grid.Row="2" FontSize="11.5" Foreground="#E3B341" TextWrapping="Wrap" LineHeight="18" Margin="2,10,0,0" Visibility="Collapsed"/>

            <!-- 站点线路卡片 -->
            <Border Grid.Row="3" Background="#1D1F22" BorderBrush="#2C3035" BorderThickness="1" CornerRadius="14" Padding="18,11,18,9" Margin="0,14,0,0">
              <StackPanel>
                <Grid Margin="0,0,0,4">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                  </Grid.ColumnDefinitions>
                  <TextBlock Text="安装流程" FontSize="11.5" FontWeight="SemiBold" Foreground="#B9C0C9" VerticalAlignment="Center"/>
                  <TextBlock x:Name="RouteHint" Grid.Column="1" Text="4 个步骤 · 自动完成" FontSize="11" Foreground="#7C8490" VerticalAlignment="Center"/>
                </Grid>
                <Canvas x:Name="RouteCanvas" Width="794" Height="52" HorizontalAlignment="Left"/>
              </StackPanel>
            </Border>

            <!-- 安装步骤列表 -->
            <Border x:Name="StepsPanel" Grid.Row="4" Background="#1F2124" BorderBrush="#2C3035" BorderThickness="1" CornerRadius="14" Padding="16,7,16,7" Margin="0,12,0,0" Visibility="Collapsed">
              <StackPanel>
                <Grid Margin="0,5">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="28"/>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                  </Grid.ColumnDefinitions>
                  <Border x:Name="Step1Badge" Width="20" Height="20" CornerRadius="10" Background="#2E3238" HorizontalAlignment="Left" VerticalAlignment="Top" Margin="0,1,0,0">
                    <TextBlock x:Name="Step1Mark" Text="" FontSize="10" FontWeight="Bold" Foreground="#FFFFFF" HorizontalAlignment="Center" VerticalAlignment="Center" Margin="0,-1.5,0,0"/>
                  </Border>
                  <StackPanel Grid.Column="1" Margin="6,0,10,0">
                    <TextBlock x:Name="Step1Title" Text="复制插件文件" FontSize="12.5" FontWeight="SemiBold" Foreground="#EDF0F2"/>
                    <TextBlock x:Name="Step1Detail" Text="写入 ui\plugins\coachannouncer" FontSize="11.5" Foreground="#8D95A0" Margin="0,3,0,0" TextWrapping="Wrap" LineHeight="17"/>
                  </StackPanel>
                  <TextBlock x:Name="Step1State" Grid.Column="2" Text="" FontSize="11.5" FontWeight="SemiBold" Foreground="#97C459" VerticalAlignment="Center"/>
                </Grid>
                <Border Height="1" Background="#2A2D31" Margin="26,3,0,3"/>
                <Grid Margin="0,5">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="28"/>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                  </Grid.ColumnDefinitions>
                  <Border x:Name="Step2Badge" Width="20" Height="20" CornerRadius="10" Background="#2E3238" HorizontalAlignment="Left" VerticalAlignment="Top" Margin="0,1,0,0">
                    <TextBlock x:Name="Step2Mark" Text="" FontSize="10" FontWeight="Bold" Foreground="#FFFFFF" HorizontalAlignment="Center" VerticalAlignment="Center" Margin="0,-1.5,0,0"/>
                  </Border>
                  <StackPanel Grid.Column="1" Margin="6,0,10,0">
                    <TextBlock x:Name="Step2Title" Text="登记到 WestPlay 插件列表" FontSize="12.5" FontWeight="SemiBold" Foreground="#EDF0F2"/>
                    <TextBlock x:Name="Step2Detail" Text="更新 ui\plugins\plugins.json" FontSize="11.5" Foreground="#8D95A0" Margin="0,3,0,0" TextWrapping="Wrap" LineHeight="17"/>
                  </StackPanel>
                  <TextBlock x:Name="Step2State" Grid.Column="2" Text="" FontSize="11.5" FontWeight="SemiBold" Foreground="#97C459" VerticalAlignment="Center"/>
                </Grid>
                <Border Height="1" Background="#2A2D31" Margin="26,3,0,3"/>
                <Grid Margin="0,5">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="28"/>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                  </Grid.ColumnDefinitions>
                  <Border x:Name="Step3Badge" Width="20" Height="20" CornerRadius="10" Background="#2E3238" HorizontalAlignment="Left" VerticalAlignment="Top" Margin="0,1,0,0">
                    <TextBlock x:Name="Step3Mark" Text="" FontSize="10" FontWeight="Bold" Foreground="#FFFFFF" HorizontalAlignment="Center" VerticalAlignment="Center" Margin="0,-1.5,0,0"/>
                  </Border>
                  <StackPanel Grid.Column="1" Margin="6,0,10,0">
                    <TextBlock x:Name="Step3Title" Text="百步地图协作补丁" FontSize="12.5" FontWeight="SemiBold" Foreground="#EDF0F2"/>
                    <TextBlock x:Name="Step3Detail" Text="已安装百步地图时自动处理语音协作与真实公里数，未安装则跳过" FontSize="11.5" Foreground="#8D95A0" Margin="0,3,0,0" TextWrapping="Wrap" LineHeight="17"/>
                  </StackPanel>
                  <TextBlock x:Name="Step3State" Grid.Column="2" Text="" FontSize="11.5" FontWeight="SemiBold" Foreground="#97C459" VerticalAlignment="Center"/>
                </Grid>
                <Border Height="1" Background="#2A2D31" Margin="26,3,0,3"/>
                <Grid Margin="0,5">
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="28"/>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                  </Grid.ColumnDefinitions>
                  <Border x:Name="Step4Badge" Width="20" Height="20" CornerRadius="10" Background="#2E3238" HorizontalAlignment="Left" VerticalAlignment="Top" Margin="0,1,0,0">
                    <TextBlock x:Name="Step4Mark" Text="" FontSize="10" FontWeight="Bold" Foreground="#FFFFFF" HorizontalAlignment="Center" VerticalAlignment="Center" Margin="0,-1.5,0,0"/>
                  </Border>
                  <StackPanel Grid.Column="1" Margin="6,0,10,0">
                    <TextBlock x:Name="Step4Title" Text="登记 Windows 卸载项" FontSize="12.5" FontWeight="SemiBold" Foreground="#EDF0F2"/>
                    <TextBlock x:Name="Step4Detail" Text="之后可在 设置 → 应用 → 安装的应用 卸载" FontSize="11.5" Foreground="#8D95A0" Margin="0,3,0,0" TextWrapping="Wrap" LineHeight="17"/>
                  </StackPanel>
                  <TextBlock x:Name="Step4State" Grid.Column="2" Text="" FontSize="11.5" FontWeight="SemiBold" Foreground="#97C459" VerticalAlignment="Center"/>
                </Grid>
              </StackPanel>
            </Border>

            <!-- 错误提示 -->
            <Border x:Name="ErrorBanner" Grid.Row="5" Background="#3A1E1E" BorderBrush="#6E2F2F" BorderThickness="1" CornerRadius="10" Padding="12,9" Margin="0,10,0,0" Visibility="Collapsed">
              <TextBlock x:Name="ErrorText" FontSize="11.5" Foreground="#FCA5A5" TextWrapping="Wrap" LineHeight="17"/>
            </Border>

            <!-- 底部说明 -->
            <Grid Grid.Row="7">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="Auto"/>
                <ColumnDefinition Width="*"/>
              </Grid.ColumnDefinitions>
              <Path Data="M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"
                    Fill="#7D8590" Width="14" Height="14" Stretch="Uniform" VerticalAlignment="Top" Margin="0,2,8,0"/>
              <TextBlock x:Name="FooterNote" Grid.Column="1" Text="不改游戏文件。之后可在 Windows「设置 → 应用」卸载，卸载时会自动还原百步补丁。"
                         FontSize="11.5" Foreground="#868E99" TextWrapping="Wrap" LineHeight="18" VerticalAlignment="Center"/>
            </Grid>

            <!-- 底部按钮 -->
            <Grid Grid.Row="8" Margin="0,14,0,0">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*"/>
                <ColumnDefinition Width="Auto"/>
              </Grid.ColumnDefinitions>
              <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                <Path Data="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z"
                      Fill="#7D8590" Width="13" Height="13" Stretch="Uniform" VerticalAlignment="Center" Margin="0,0,7,0"/>
                <TextBlock x:Name="FooterTime" Text="安装约 10 秒" FontSize="11.5" Foreground="#868E99" VerticalAlignment="Center"/>
              </StackPanel>
              <StackPanel Grid.Column="1" Orientation="Horizontal">
                <Button x:Name="BtnFooterSecondary" Content="取消" Style="{StaticResource SecondaryButton}" Height="40" MinWidth="88" Margin="0,0,10,0"/>
                <Button x:Name="BtnFooterPrimary" Content="安装" Style="{StaticResource PrimaryButton}" Height="40" MinWidth="116"/>
              </StackPanel>
            </Grid>
          </Grid>
        </Grid>
      </Grid>
    </Border>
  </Grid>
</Window>
'@

# --- 解析 XAML ---
$reader = New-Object System.Xml.XmlNodeReader ([xml]$xaml)
$window = [Windows.Markup.XamlReader]::Load($reader)
$script:window = $window

$script:ui = @{}
foreach ($name in @(
    'TopVersion','BtnMin','BtnClose','HeroKicker','HeroTitle','HeroSub','RouteHint','RouteCanvas',
    'TargetCard','RowWpPath','RowWpPill','RowWpPillCheck','RowWpPillText','BtnChangeDir',
    'RowEts2Sub','RowEts2Pill','RowEts2PillCheck','RowEts2PillText',
    'RowBaibuSub','RowBaibuPill','RowBaibuPillCheck','RowBaibuPillText',
    'MainError','StepsPanel','ErrorBanner','ErrorText',
    'FooterNote','FooterTime','BtnFooterSecondary','BtnFooterPrimary','Content','OuterRoot'
)) {
  $script:ui[$name] = $window.FindName($name)
}

$script:stepUi = @()
for ($i = 1; $i -le 4; $i++) {
  $script:stepUi += [pscustomobject]@{
    Badge  = $window.FindName("Step${i}Badge")
    Mark   = $window.FindName("Step${i}Mark")
    Title  = $window.FindName("Step${i}Title")
    Detail = $window.FindName("Step${i}Detail")
    State  = $window.FindName("Step${i}State")
  }
}

# 圆角裁切：让背景渐变和装饰都被外层圆角裁掉
$script:ui.Content.Clip = New-Object System.Windows.Media.RectangleGeometry((New-Object System.Windows.Rect(0, 0, 920, 612)), 16, 16)

# 任务栏/Alt+Tab 图标：用 exe 自己的图标，而不是 PowerShell 的
try {
  if ($ExePath -and (Test-Path -LiteralPath $ExePath)) {
    $ico = [System.Drawing.Icon]::ExtractAssociatedIcon($ExePath)
    if ($ico) {
      $src = [System.Windows.Interop.Imaging]::CreateBitmapSourceFromHIcon(
        $ico.Handle,
        [System.Windows.Int32Rect]::Empty,
        [System.Windows.Media.Imaging.BitmapSizeOptions]::FromEmptyOptions()
      )
      $window.Icon = $src
    }
  }
} catch {
  # 图标取不到不影响使用
}

# --- 站点线路（安装步骤的进度可视化） ---
$script:routeNames = @('复制插件', '登记插件', '百步协作', '卸载登记')
$script:route = @{ Stations = @(); Lines = @() }

function Add-Line($canvas, [double]$x1, [double]$y1, [double]$x2, [double]$y2, $stroke, [double]$thickness, [double]$opacity = 1) {
  $ln = New-Object System.Windows.Shapes.Line
  $ln.X1 = $x1; $ln.Y1 = $y1; $ln.X2 = $x2; $ln.Y2 = $y2
  $ln.Stroke = $stroke
  $ln.StrokeThickness = $thickness
  $ln.Opacity = $opacity
  $ln.StrokeStartLineCap = [System.Windows.Media.PenLineCap]::Round
  $ln.StrokeEndLineCap = [System.Windows.Media.PenLineCap]::Round
  [void]$canvas.Children.Add($ln)
  return $ln
}

function Initialize-Route($canvas) {
  $count = 4
  $w = 794.0
  $y = 15.0
  $centers = @()
  for ($i = 0; $i -lt $count; $i++) {
    $centers += ($w * ($i + 0.5) / $count)
  }
  for ($i = 0; $i -lt $count - 1; $i++) {
    $ln = Add-Line $canvas $centers[$i] $y $centers[$i + 1] $y (Get-Brush '#383C43') 2.0 1.0
    $script:route.Lines += $ln
  }
  for ($i = 0; $i -lt $count; $i++) {
    $c = $centers[$i]

    $ring = New-Object System.Windows.Shapes.Ellipse
    $ring.Width = 26
    $ring.Height = 26
    $ring.Stroke = Get-Brush '#97C459'
    $ring.StrokeThickness = 1.5
    $ring.Fill = $null
    $ring.Opacity = 0.45
    $ring.Visibility = 'Collapsed'
    [System.Windows.Controls.Canvas]::SetLeft($ring, $c - 13)
    [System.Windows.Controls.Canvas]::SetTop($ring, $y - 13)
    [void]$canvas.Children.Add($ring)

    $dot = New-Object System.Windows.Shapes.Ellipse
    $dot.Width = 18
    $dot.Height = 18
    $dot.Fill = Get-Brush '#1B1D20'
    $dot.Stroke = Get-Brush '#454A52'
    $dot.StrokeThickness = 1.5
    [System.Windows.Controls.Canvas]::SetLeft($dot, $c - 9)
    [System.Windows.Controls.Canvas]::SetTop($dot, $y - 9)
    [void]$canvas.Children.Add($dot)

    $mark = New-Object System.Windows.Controls.TextBlock
    $mark.Text = [string]($i + 1)
    $mark.FontSize = 9.5
    $mark.FontWeight = [System.Windows.FontWeights]::Bold
    $mark.Foreground = Get-Brush '#7E8691'
    $mark.Width = 20
    $mark.TextAlignment = [System.Windows.TextAlignment]::Center
    [System.Windows.Controls.Canvas]::SetLeft($mark, $c - 10)
    [System.Windows.Controls.Canvas]::SetTop($mark, $y - 7.2)
    [void]$canvas.Children.Add($mark)

    $label = New-Object System.Windows.Controls.TextBlock
    $label.Text = $script:routeNames[$i]
    $label.Width = 180
    $label.TextAlignment = [System.Windows.TextAlignment]::Center
    $label.FontSize = 11.5
    $label.Foreground = Get-Brush '#8B929D'
    [System.Windows.Controls.Canvas]::SetLeft($label, $c - 90)
    [System.Windows.Controls.Canvas]::SetTop($label, $y + 17)
    [void]$canvas.Children.Add($label)

    $script:route.Stations += [pscustomobject]@{
      Ring   = $ring
      Dot    = $dot
      Mark   = $mark
      Label  = $label
      Number = [string]($i + 1)
    }
  }
}

Initialize-Route $script:ui.RouteCanvas

function Update-Route($steps) {
  $statuses = @('pending', 'pending', 'pending', 'pending')
  if ($steps) {
    for ($i = 0; $i -lt 4 -and $i -lt $steps.Count; $i++) {
      $statuses[$i] = [string]$steps[$i].status
    }
  }
  for ($i = 0; $i -lt $script:route.Stations.Count; $i++) {
    $st = $script:route.Stations[$i]
    $status = $statuses[$i]
    $fill = '#1B1D20'; $stroke = '#454A52'; $mark = $st.Number; $markColor = '#7E8691'
    $labelColor = '#8B929D'; $ringVis = 'Collapsed'; $weight = 'Normal'
    switch ($status) {
      'running' {
        $fill = '#97C459'; $stroke = '#97C459'; $mark = $st.Number; $markColor = '#131517'
        $labelColor = '#F2F4F6'; $ringVis = 'Visible'; $weight = 'SemiBold'
      }
      'ok' {
        $fill = '#97C459'; $stroke = '#97C459'; $mark = '✓'; $markColor = '#131517'
        $labelColor = '#E8ECEF'; $weight = 'SemiBold'
      }
      'skip' {
        $fill = '#343941'; $stroke = '#4A5058'; $mark = '–'; $markColor = '#A7AFBA'
        $labelColor = '#8B929D'
      }
      'warn' {
        $fill = '#E3B341'; $stroke = '#E3B341'; $mark = '!'; $markColor = '#1D1508'
        $labelColor = '#E3B341'; $weight = 'SemiBold'
      }
      'error' {
        $fill = '#E06C6C'; $stroke = '#E06C6C'; $mark = '✕'; $markColor = '#1E0E0E'
        $labelColor = '#F08A8A'; $weight = 'SemiBold'
      }
      default {
        $fill = '#1B1D20'; $stroke = '#454A52'; $mark = $st.Number; $markColor = '#7E8691'
        $labelColor = '#8B929D'; $weight = 'Normal'
      }
    }
    $st.Dot.Fill = Get-Brush $fill
    $st.Dot.Stroke = Get-Brush $stroke
    $st.Mark.Text = $mark
    $st.Mark.Foreground = Get-Brush $markColor
    $st.Label.Foreground = Get-Brush $labelColor
    if ($weight -eq 'SemiBold') {
      $st.Label.FontWeight = [System.Windows.FontWeights]::SemiBold
    } else {
      $st.Label.FontWeight = [System.Windows.FontWeights]::Normal
    }
    $st.Ring.Visibility = $ringVis
  }
  for ($i = 0; $i -lt $script:route.Lines.Count; $i++) {
    $status = $statuses[$i]
    $line = $script:route.Lines[$i]
    if ($status -eq 'ok' -or $status -eq 'skip' -or $status -eq 'warn') {
      $line.Stroke = Get-Brush '#97C459'
      $line.Opacity = 0.9
    } elseif ($status -eq 'error') {
      $line.Stroke = Get-Brush '#8A4444'
      $line.Opacity = 0.9
    } else {
      $line.Stroke = Get-Brush '#383C43'
      $line.Opacity = 1.0
    }
  }
}

# --- 与服务端通信 ---
function Invoke-Api([string]$path, [string]$method = 'GET', [string]$body = '') {
  $sep = if ($path.Contains('?')) { '&' } else { '?' }
  $url = "http://127.0.0.1:$($script:Port)$path$sep" + "t=$($script:Token)"
  $wc = New-Object System.Net.WebClient
  $wc.Encoding = [System.Text.Encoding]::UTF8
  try {
    if ($method -eq 'POST') {
      return $wc.UploadString($url, 'POST', $body)
    }
    return $wc.DownloadString($url)
  } finally {
    $wc.Dispose()
  }
}

function Set-Pill($pill, $textBlock, $check, [string]$kind, [string]$text) {
  switch ($kind) {
    'green' {
      $pill.Background = Get-Brush '#1E2E25'
      $textBlock.Foreground = Get-Brush '#97C459'
      $check.Fill = Get-Brush '#97C459'
      $check.Visibility = 'Visible'
    }
    'amber' {
      $pill.Background = Get-Brush '#33291B'
      $textBlock.Foreground = Get-Brush '#E3B341'
      $check.Visibility = 'Collapsed'
    }
    'red' {
      $pill.Background = Get-Brush '#33201F'
      $textBlock.Foreground = Get-Brush '#F08A8A'
      $check.Visibility = 'Collapsed'
    }
    default {
      $pill.Background = Get-Brush '#26292E'
      $textBlock.Foreground = Get-Brush '#8F97A2'
      $check.Visibility = 'Collapsed'
    }
  }
  $textBlock.Text = $text
}

function Get-WestPlayVersionText([string]$root) {
  try {
    $exe = Join-Path $root 'westplay.exe'
    if (Test-Path -LiteralPath $exe) {
      $pv = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion
      if ($pv) {
        $parts = @($pv.Trim() -split '\.')
        if ($parts.Count -ge 3) { return 'CN ' + ($parts[0..2] -join '.') }
        return 'CN ' + $pv.Trim()
      }
    }
  } catch { }
  return '已找到'
}

function Update-MainView($s) {
  $script:ui.TargetCard.Visibility = 'Visible'
  $script:ui.StepsPanel.Visibility = 'Collapsed'
  $script:ui.ErrorBanner.Visibility = 'Collapsed'
  $script:ui.MainError.Visibility = 'Collapsed'

  $script:ui.HeroKicker.Text = '安装向导'
  $script:ui.HeroTitle.Text = '把客运报站装进 WestPlay'
  $script:ui.HeroSub.Text = '不改游戏文件。装好后在车机主屏打开「客运报站」，下一站、剩余距离和语音播报就都就位了。'

  $script:ui.RouteHint.Text = '4 个步骤 · 自动完成'
  Update-Route $null

  $script:ui.FooterNote.Text = '不改游戏文件。之后可在 Windows「设置 → 应用」卸载，卸载时会自动还原百步补丁。'
  $script:ui.FooterTime.Text = '安装约 10 秒'
  $script:ui.BtnFooterSecondary.Content = '取消'
  $script:ui.BtnFooterSecondary.IsEnabled = $true
  $script:ui.BtnFooterSecondary.Visibility = 'Visible'
  $script:ui.BtnFooterPrimary.Content = '安装'

  $wp = $s.westplay
  $mainError = ''
  if ($wp.ok) {
    $script:ui.RowWpPath.Text = [string]$wp.path
    $verText = Get-WestPlayVersionText ([string]$wp.path)
    Set-Pill $script:ui.RowWpPill $script:ui.RowWpPillText $script:ui.RowWpPillCheck 'green' $verText
  } else {
    $script:ui.RowWpPath.Text = '未自动找到安装目录'
    Set-Pill $script:ui.RowWpPill $script:ui.RowWpPillText $script:ui.RowWpPillCheck 'red' '未找到'
    $mainError = '没有自动找到 WestPlay。请点「更改」选择包含 westplay.exe 的文件夹。'
  }
  if ($s.dirError) {
    $mainError = [string]$s.dirError
  }
  if ($mainError) {
    $script:ui.MainError.Text = $mainError
    $script:ui.MainError.Visibility = 'Visible'
  }

  if ($s.ets2.running) {
    $script:ui.RowEts2Sub.Text = '游戏正在运行，装好后请重新启动游戏'
    Set-Pill $script:ui.RowEts2Pill $script:ui.RowEts2PillText $script:ui.RowEts2PillCheck 'amber' '运行中'
  } else {
    $script:ui.RowEts2Sub.Text = '已关闭，安装过程不会打断游戏'
    Set-Pill $script:ui.RowEts2Pill $script:ui.RowEts2PillText $script:ui.RowEts2PillCheck 'green' '已关闭'
  }

  if (-not $wp.ok) {
    $script:ui.RowBaibuSub.Text = '定位到 WestPlay 后自动检测'
    Set-Pill $script:ui.RowBaibuPill $script:ui.RowBaibuPillText $script:ui.RowBaibuPillCheck 'gray' '待检测'
  } elseif (-not $s.baibu.installed) {
    $script:ui.RowBaibuSub.Text = '未检测到，将跳过协作补丁（报站独立可用）'
    Set-Pill $script:ui.RowBaibuPill $script:ui.RowBaibuPillText $script:ui.RowBaibuPillCheck 'gray' '未安装'
  } elseif ($s.baibu.patched) {
    $script:ui.RowBaibuSub.Text = '已安装，协作补丁已就绪（语音 + 真实公里数）'
    Set-Pill $script:ui.RowBaibuPill $script:ui.RowBaibuPillText $script:ui.RowBaibuPillCheck 'green' '已就绪'
  } else {
    $script:ui.RowBaibuSub.Text = '已安装，将自动打协作补丁（语音 + 真实公里数，可回滚）'
    Set-Pill $script:ui.RowBaibuPill $script:ui.RowBaibuPillText $script:ui.RowBaibuPillCheck 'green' '已安装'
  }

  $canInstall = [bool]$wp.ok -and -not $s.dirError
  $script:ui.BtnFooterPrimary.IsEnabled = $canInstall
}

function Update-Steps($s) {
  $steps = $s.steps
  for ($i = 0; $i -lt $script:stepUi.Count; $i++) {
    $st = $script:stepUi[$i]
    $data = $null
    if ($steps -and $i -lt $steps.Count) { $data = $steps[$i] }
    if ($data) {
      $status = [string]$data.status
      if ($data.title) { $st.Title.Text = [string]$data.title }
      $detail = [string]$data.detail
    } else {
      $status = 'pending'
      $detail = ''
    }
    if ($detail) {
      $st.Detail.Text = $detail
      $st.Detail.Visibility = 'Visible'
    } else {
      $st.Detail.Visibility = 'Collapsed'
    }
    $bg = '#2E3238'; $mark = ''; $fg = '#FFFFFF'; $stateText = ''; $stateBrush = '#8F97A2'
    switch ($status) {
      'running' { $bg = '#97C459'; $mark = '…'; $fg = '#131517'; $stateText = '处理中'; $stateBrush = '#97C459' }
      'ok'      { $bg = '#97C459'; $mark = '✓'; $fg = '#131517'; $stateText = '完成';   $stateBrush = '#97C459' }
      'skip'    { $bg = '#33373D'; $mark = '–'; $fg = '#9AA2AD'; $stateText = '跳过';   $stateBrush = '#8F97A2' }
      'warn'    { $bg = '#E3B341'; $mark = '!'; $fg = '#1D1508'; $stateText = '注意';   $stateBrush = '#E3B341' }
      'error'   { $bg = '#E06C6C'; $mark = '✕'; $fg = '#1E0E0E'; $stateText = '失败';   $stateBrush = '#F08A8A' }
      default   { $bg = '#2E3238'; $mark = '';  $fg = '#FFFFFF'; $stateText = '';       $stateBrush = '#8F97A2' }
    }
    $st.Badge.Background = Get-Brush $bg
    $st.Mark.Text = $mark
    $st.Mark.Foreground = Get-Brush $fg
    $st.State.Text = $stateText
    $st.State.Foreground = Get-Brush $stateBrush
  }
}

function Update-InstallView($s) {
  $script:ui.TargetCard.Visibility = 'Collapsed'
  $script:ui.MainError.Visibility = 'Collapsed'
  $script:ui.StepsPanel.Visibility = 'Visible'
  $script:ui.ErrorBanner.Visibility = 'Collapsed'
  Update-Steps $s
  Update-Route $s.steps

  if ($script:phase -eq 'installing') {
    $script:ui.HeroKicker.Text = '正在安装'
    $script:ui.HeroTitle.Text = '正在把客运报站装进 WestPlay'
    $script:ui.HeroSub.Text = '正在写入车机插件与语音素材，只需要几秒，请不要关闭窗口。'
    $script:ui.RouteHint.Text = '正在安装 · 请稍候'
    $script:ui.FooterNote.Text = '安装完成前请不要关闭窗口，也不要强行退出 WestPlay。'
    $script:ui.FooterTime.Text = '大约只需几秒'
    $script:ui.BtnFooterSecondary.Content = '取消'
    $script:ui.BtnFooterSecondary.IsEnabled = $false
    $script:ui.BtnFooterSecondary.Visibility = 'Visible'
    $script:ui.BtnFooterPrimary.Content = '正在安装…'
    $script:ui.BtnFooterPrimary.IsEnabled = $false
  } elseif ($script:phase -eq 'done') {
    $script:ui.HeroKicker.Text = '安装完成'
    $script:ui.HeroTitle.Text = '客运报站已装好'
    $script:ui.HeroSub.Text = '请彻底退出 WestPlay（包括托盘）后重新启动。主屏会出现「客运报站」，不打开应用页也会照常语音报站。'
    $warnCount = 0
    if ($s.steps) {
      foreach ($doneStep in $s.steps) {
        if ([string]$doneStep.status -eq 'warn') { $warnCount += 1 }
      }
    }
    if ($warnCount -gt 0) {
      $script:ui.RouteHint.Text = "已完成 · $warnCount 项需注意"
    } else {
      $script:ui.RouteHint.Text = '4 个步骤 · 全部完成'
    }
    $script:ui.FooterNote.Text = '之后可在 Windows「设置 → 应用」卸载「客运报站」，卸载会自动还原百步补丁。'
    $script:ui.FooterTime.Text = '安装完成'
    $script:ui.BtnFooterSecondary.Visibility = 'Collapsed'
    $script:ui.BtnFooterPrimary.Content = '完成'
    $script:ui.BtnFooterPrimary.IsEnabled = $true
  } else {
    $script:ui.HeroKicker.Text = '安装未完成'
    $script:ui.HeroTitle.Text = '安装没有完成'
    $script:ui.HeroSub.Text = '安装过程中遇到问题，可修正后重试，或返回更换 WestPlay 目录。'
    $script:ui.RouteHint.Text = '安装中断'
    $script:ui.FooterNote.Text = '可关闭窗口后在命令行用 --dry-run 查看安装计划。'
    $script:ui.FooterTime.Text = '等待重试'
    $script:ui.BtnFooterSecondary.Content = '返回'
    $script:ui.BtnFooterSecondary.IsEnabled = $true
    $script:ui.BtnFooterSecondary.Visibility = 'Visible'
    $script:ui.BtnFooterPrimary.Content = '重试'
    $script:ui.BtnFooterPrimary.IsEnabled = [bool]$s.westplay.ok
    $msg = '未知错误'
    if ($s.result -and $s.result.message) { $msg = [string]$s.result.message }
    $hasStepError = $false
    if ($s.steps) {
      foreach ($stepItem in $s.steps) {
        if ([string]$stepItem.status -eq 'error') { $hasStepError = $true }
      }
    }
    $script:ui.ErrorText.Text = $msg
    if ($hasStepError) {
      # 错误原因已经显示在对应步骤的说明里，不重复贴一遍
      $script:ui.ErrorBanner.Visibility = 'Collapsed'
    } else {
      $script:ui.ErrorBanner.Visibility = 'Visible'
    }
  }
}

function Apply-State($s) {
  $script:state = $s
  $newPhase = [string]$s.phase
  if ($script:phase -ne $newPhase) {
    $script:phase = $newPhase
    $script:forceMain = $false
  }
  $script:installing = [bool]$s.busy -or ($script:phase -eq 'installing')
  $ver = [string]$s.version
  $script:ui.TopVersion.Text = if ($ver) { "v$ver" } else { '安装程序' }

  if ($script:phase -eq 'installing' -or $script:phase -eq 'done' -or ($script:phase -eq 'error' -and -not $script:forceMain)) {
    Update-InstallView $s
  } else {
    Update-MainView $s
  }
}

function Poll-State {
  if ($script:closed -or $script:polling) { return }
  $script:polling = $true
  try {
    $json = Invoke-Api '/state'
    $s = $json | ConvertFrom-Json
    $srev = [int]$s.rev
    if ($srev -ne $script:rev) {
      $script:rev = $srev
      Apply-State $s
    }
  } catch {
    # 服务端暂时不可用：保持当前界面
  } finally {
    $script:polling = $false
  }
}

function Request-Close {
  if ($script:installing) { return }
  if ($script:closed) { return }
  $script:closed = $true
  try { $script:timer.Stop() } catch { }
  try { [void](Invoke-Api '/close' 'POST' '{}') } catch { }
  try { $script:window.Close() } catch { }
}

function Start-InstallRequest {
  if ($script:installing) { return }
  $script:installing = $true
  $script:forceMain = $false
  try {
    $script:ui.BtnFooterPrimary.IsEnabled = $false
  } catch { }
  try {
    $resp = Invoke-Api '/install' 'POST' '{}'
    $s = $resp | ConvertFrom-Json
    $script:rev = [int]$s.rev
    Apply-State $s
  } catch {
    $script:installing = $false
    try { $script:ui.BtnFooterPrimary.IsEnabled = $true } catch { }
  }
}

# --- 事件 ---
$window.Add_MouseLeftButtonDown({
  try { $script:window.DragMove() } catch { }
})

$window.Add_Closing({
  param($sender, $e)
  if ($script:installing -and -not $script:closed) {
    $e.Cancel = $true
  }
})

$script:ui.BtnMin.Add_Click({
  $script:window.WindowState = [System.Windows.WindowState]::Minimized
})

$script:ui.BtnClose.Add_Click({
  Request-Close
})

$script:ui.BtnFooterSecondary.Add_Click({
  if ($script:installing) { return }
  if ($script:phase -eq 'error') {
    $script:forceMain = $true
    if ($script:state) {
      $script:phase = ''
      $script:installing = $false
      Update-MainView $script:state
    }
    return
  }
  Request-Close
})

$script:ui.BtnFooterPrimary.Add_Click({
  if ($script:installing) { return }
  if ($script:phase -eq 'done') { Request-Close; return }
  if ($script:phase -eq 'error') {
    if ($script:state -and $script:state.westplay -and $script:state.westplay.ok) {
      Start-InstallRequest
    }
    return
  }
  Start-InstallRequest
})

$script:ui.BtnChangeDir.Add_Click({
  if ($script:installing) { return }
  $cur = ''
  if ($script:state -and $script:state.westplay -and $script:state.westplay.ok) {
    $cur = [string]$script:state.westplay.path
  }
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = '选择 WestPlay 安装目录（包含 westplay.exe 的文件夹）'
  $dlg.ShowNewFolderButton = $false
  if ($cur -and (Test-Path -LiteralPath $cur)) { $dlg.SelectedPath = $cur }
  $res = $dlg.ShowDialog()
  if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
    $payload = @{ path = $dlg.SelectedPath } | ConvertTo-Json -Compress
    try {
      $json = Invoke-Api '/set-dir' 'POST' $payload
      $s = $json | ConvertFrom-Json
      $script:rev = [int]$s.rev
      $script:phase = ''
      Apply-State $s
    } catch {
      $script:ui.MainError.Text = '无法访问安装器服务，请重新打开安装程序。'
      $script:ui.MainError.Foreground = Get-Brush '#F08A8A'
      $script:ui.MainError.Visibility = 'Visible'
    }
  }
  $dlg.Dispose()
})

# --- 定时拉取安装状态 ---
$script:timer = New-Object System.Windows.Threading.DispatcherTimer
$script:timer.Interval = [TimeSpan]::FromMilliseconds(150)
$script:timer.Add_Tick({ Poll-State })
$script:timer.Start()

# 初始状态
Poll-State

[void]$window.ShowDialog()
$script:closed = $true
try { $script:timer.Stop() } catch { }
